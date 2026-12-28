/* Fleet Manager — safety & compliance module (workers).
   Policies / procedures / SDS with read-and-sign, bulletins, safety meetings, field-level
   hazard assessments (FLHA), incident reports + investigations, corrective actions,
   training courses with quizzes, tickets / certificates, worker records and a compliance dashboard.
   Plugs into app.js (same local store, outbox sync, layout and form wiring). Works offline. */
(function () {
  'use strict';
  window.FleetSafety = function (C) {
    var esc = C.esc, field = C.field, select = C.select, str = C.str, int = C.int, num = C.num, dt = C.dt;
    var pages = C.pages, forms = C.forms, acts = C.acts;
    var UUIDRE = '([0-9a-fA-F-]{36})';
    function S() { return C.S; }
    function me() { return C.user; }
    function admin() { return C.isAdmin(); }
    function uuid() { return window.FleetSync.uuid(); }
    function list(t) { return S().list(t); }
    function get(t, id) { return S().get(t, id); }
    function today() { return C.today(); }
    function nl2br(s) { return esc(s || '').replace(/\n/g, '<br>'); }
    function plural(n, one, many) { return n + ' ' + (n === 1 ? one : (many || one + 's')); }
    function nowLocal(iso) { var d = iso ? new Date(iso) : new Date(); return C.localDay(d.toISOString()) + 'T' + C.pad(d.getHours()) + ':' + C.pad(d.getMinutes()); }
    function addMonths(s, n) { var p = s.split('-').map(Number), d = new Date(Date.UTC(p[0], p[1] - 1 + Number(n), 1)), last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate(); return d.getUTCFullYear() + '-' + C.pad(d.getUTCMonth() + 1) + '-' + C.pad(Math.min(p[2], last)); }
    function workers() { return C.DB.users.filter(function (u) { return u.active && !u.profile.deleted; }).sort(function (a, b) { return String(a.name).localeCompare(String(b.name)); }); }
    function name(id) { return C.driverName(id) || '—'; }
    function back(href, text) { return '<p class="no-print"><a href="' + href + '">← ' + esc(text) + '</a></p>'; }
    function chk(label, nm, on, extra) { return '<label class="confirm"><input type="checkbox" name="' + nm + '"' + (on ? ' checked' : '') + (extra ? ' ' + extra : '') + '><span>' + label + '</span></label>'; }
    function yes(v) { return v === 'on' || v === true || v === '1'; }
    function stamp(id, table) { return C.pending(table, id); }

    // ---------- reference lists (Alberta trucking) ----------
    var TICKET_CSO = 'Common Safety Orientation (CSO)';
    var TICKET_HOS = 'Hours of Service (HOS)';
    var TICKET_LOAD = 'Commercial Vehicles (Load Securement / Weights & Dimensions)';
    var TICKET_TYPES = ['TDG (Transportation of Dangerous Goods)', 'WHMIS 2015', 'H2S Alive', 'Standard First Aid & CPR', 'Fall Protection', 'Ground Disturbance',
      'Confined Space', 'Air Brake (Q endorsement)', TICKET_CSO, TICKET_HOS, 'Defensive Driving', 'Fire Extinguisher', TICKET_LOAD, 'Other'];
    var TICKET_MONTHS = { 'TDG (Transportation of Dangerous Goods)': 36, 'WHMIS 2015': 12, 'H2S Alive': 36, 'Standard First Aid & CPR': 36, 'Fall Protection': 36, 'Ground Disturbance': 36, 'Confined Space': 36 };
    TICKET_MONTHS[TICKET_CSO] = 36;
    // Energy Safety Canada replaced Petroleum Safety Training (PST) with CSO. Old stored rows and paper cards that say PST still count as CSO.
    var TICKET_TYPE_ALIASES = {
      'Petroleum Safety Training (PST)': TICKET_CSO, 'Petroleum Safety Training': TICKET_CSO, 'PST': TICKET_CSO,
      'Load Securement / Weights & Dimensions': TICKET_LOAD, 'Load Securement (NSC Std 10)': TICKET_LOAD,
      'Load Securement': TICKET_LOAD, 'NSC Std 10': TICKET_LOAD, 'NSC Standard 10': TICKET_LOAD,
      'Weights & Dimensions': TICKET_LOAD, 'Weights and Dimensions': TICKET_LOAD,
      'Alberta Hours of Service': TICKET_HOS, 'Hours of Service': TICKET_HOS, 'HOS': TICKET_HOS,
      'Commercial Vehicles': TICKET_LOAD, 'Commercial Vehicle': TICKET_LOAD,
      'Comercial Vehicles': TICKET_LOAD, 'Comercial Vehicle': TICKET_LOAD
    };
    function canonTicketType(v) {
      var s = String(v || '').trim(); if (!s) return s;
      if (TICKET_TYPE_ALIASES[s]) return TICKET_TYPE_ALIASES[s];
      var k = Object.keys(TICKET_TYPE_ALIASES).filter(function (a) { return a.toLowerCase() === s.toLowerCase(); })[0];
      return k ? TICKET_TYPE_ALIASES[k] : s;
    }
    function ticketTypeLabel(t) {
      if (!t) return '';
      if (t.ticket_type === 'Other') return t.title || 'Other';
      return canonTicketType(t.ticket_type);
    }
    // Tiles use a short name when the official type is long (Commercial Vehicles).
    function ticketTypeShort(type) {
      type = canonTicketType(type);
      return type === TICKET_LOAD ? 'Commercial Vehicles' : type;
    }
    function sameTicketType(a, b) { return canonTicketType(a) === canonTicketType(b); }
    function isRequiredHeld(t) { return requiredTickets().some(function (type) { return sameTicketType(t.ticket_type, type); }); }
    function adminUI() { return C.adminView ? C.adminView() : admin(); }
    var DOC_CATS = { policy: 'Policies', procedure: 'Safe job procedures', sds: 'Safety data sheets', form: 'Forms', other: 'Other documents' };
    var DOC_ONE = { policy: 'policy', procedure: 'procedure', sds: 'SDS', form: 'form', other: 'document' };
    var AUDIENCE = [['all', 'Everyone'], ['employee', 'Drivers / employees'], ['admin', 'Admins'], ['selected', 'Selected workers only']];
    var INC_TYPES = { injury: 'Injury', near_miss: 'Near miss', vehicle_collision: 'Vehicle collision', property_damage: 'Property / equipment damage', spill: 'Spill / dangerous goods release', fire: 'Fire', other: 'Other' };
    var TREATMENT = { none: 'No treatment', first_aid: 'First aid', medical_aid: 'Medical aid', lost_time: 'Lost time', fatality: 'Fatality' };
    var INC_STATUS = { reported: 'Reported', investigating: 'Investigating', closed: 'Closed' };
    var CA_STATUS = { open: 'Open', in_progress: 'In progress', done: 'Done — waiting for sign-off', closed: 'Closed' };
    var MEET_TYPES = { toolbox: 'Toolbox talk', safety_meeting: 'Safety meeting', orientation: 'Orientation', other: 'Other' };
    var TOPICS = ['Winter driving and chaining up', 'Hours of service and fatigue', 'Load securement (NSC Standard 10)', 'Coupling and uncoupling', 'Three-point contact on steps and decks',
      'H2S awareness and sour sites', 'Backing and using a spotter', 'TDG placards and shipping documents', 'Pre-trip inspections and defects', 'Wildlife on the road',
      'Working alone and check-ins', 'WHMIS 2015 labels and SDS', 'Spill response', 'Distracted driving', 'Lease roads and road bans', 'Slips, trips and falls in winter'];
    var HAZARDS = [
      ['Driving', [['weather', 'Weather / road conditions (ice, snow, fog, dust)'], ['fatigue', 'Fatigue / hours of service'], ['traffic', 'Heavy traffic or construction zone'],
        ['wildlife', 'Wildlife on the road'], ['lease', 'Lease road / unfamiliar route / road bans'], ['night', 'Night driving / poor visibility']]],
      ['Site', [['powerlines', 'Overhead power lines'], ['ground', 'Uneven, soft or slippery ground'], ['backing', 'Backing / tight spaces (spotter needed)'],
        ['traffic_site', 'Other equipment or people moving on site'], ['h2s', 'H2S / sour gas area'], ['lighting', 'Poor lighting'], ['alone', 'Working alone']]],
      ['Load & equipment', [['securement', 'Load securement / load shift'], ['dg', 'Dangerous goods (TDG placards and papers)'], ['coupling', 'Coupling / uncoupling'],
        ['heights', 'Working at heights (decks, tarping, climbing)'], ['overweight', 'Overweight / over-dimension load'], ['defect', 'Known equipment defect']]],
      ['Body', [['slips', 'Getting in and out of the cab (3-point contact)'], ['lifting', 'Lifting chains, binders or tarps'], ['pinch', 'Pinch points / moving parts'],
        ['cold', 'Extreme cold or heat'], ['noise', 'Noise'], ['dust', 'Dust, fumes or chemicals']]]
    ];
    var PPE = ['Hard hat', 'Safety glasses', 'Gloves', 'Steel-toe boots', 'Hi-vis vest / coveralls', 'FR coveralls', 'H2S monitor', 'Hearing protection', 'Fall protection', 'Winter gear'];

    // ---------- who needs what ----------
    function profileOf(wid) { var p = (S().data.profiles || {})[wid]; return p || null; }
    function inAudience(item, wid) {
      if (!item) return false;
      var p = profileOf(wid), role = p ? p.role : 'employee';
      if (item.audience === 'selected') return (item.assigned_to || []).indexOf(wid) >= 0;
      if (item.audience === 'employee') return role !== 'admin';
      if (item.audience === 'admin') return role === 'admin';
      return true;
    }
    function acks(kind, itemId) { return list('acknowledgements').filter(function (a) { return a.kind === kind && a.item_id === itemId; }); }
    function ackOf(kind, item, wid) { var v = item.version || 1; return acks(kind, item.id).filter(function (a) { return a.worker_id === wid && (a.version || 1) === v; })[0] || null; }
    function lastAck(kind, item, wid) { return acks(kind, item.id).filter(function (a) { return a.worker_id === wid; }).sort(function (a, b) { return (b.version || 1) - (a.version || 1); })[0] || null; }
    function docs(cat) { return list('documents').filter(function (d) { return (!cat || d.category === cat) && (d.published || admin()); }).sort(function (a, b) { return (a.code || a.title || '').localeCompare(b.code || b.title || '', 'en', { numeric: true }); }); }
    function docsToSign(wid) { return list('documents').filter(function (d) { return d.published && d.requires_signoff && inAudience(d, wid) && !ackOf('document', d, wid); }); }
    function liveBulletins() { var t = today(); return list('bulletins').filter(function (b) { return b.published && (!b.expires_on || b.expires_on >= t); }).sort(function (a, b) { return String(b.published_at || b.created_at).localeCompare(String(a.published_at || a.created_at)); }); }
    function bulletinsToAck(wid) { return liveBulletins().filter(function (b) { return b.requires_ack && inAudience(b, wid) && !ackOf('bulletin', b, wid); }); }
    function records(wid) { return list('training_records').filter(function (r) { return r.worker_id === wid; }).sort(function (a, b) { return String(b.completed_on).localeCompare(String(a.completed_on)); }); }
    function courseRecord(c, wid) { return records(wid).filter(function (r) { return r.course_id === c.id; })[0] || null; }
    function requiredCourses(wid) { return list('courses').filter(function (c) { return c.published && c.required && inAudience(c, wid); }); }
    function level(date) {
      if (!date) return 'unknown';
      var w = C.windows(), d = C.daysBetween(today(), date);
      return d < 0 ? 'expired' : d <= w.w1 ? 'window1' : d <= w.w2 ? 'window2' : 'ok';
    }
    function courseLevel(c, wid) { var r = courseRecord(c, wid); return !r ? 'missing' : !r.expires_on ? 'ok' : level(r.expires_on); }
    function coursesDue(wid) { return requiredCourses(wid).filter(function (c) { var l = courseLevel(c, wid); return l === 'missing' || l === 'expired' || l === 'window1'; }); }
    function ticketsOf(wid) { return list('tickets').filter(function (t) { return t.worker_id === wid; }).sort(function (a, b) { return String(a.expires_on || '9999').localeCompare(String(b.expires_on || '9999')); }); }
    function ticketLevel(t) { return t.expires_on ? level(t.expires_on) : 'ok'; }
    function requiredTickets() {
      var r = C.DB.settings.required_tickets, out = [], seen = {};
      (Array.isArray(r) ? r : []).forEach(function (t) {
        t = canonTicketType(t);
        if (t && !seen[t]) { seen[t] = 1; out.push(t); }
      });
      return out;
    }
    function recordOf(wid) { return get('worker_records', wid) || list('worker_records').filter(function (r) { return r.worker_id === wid; })[0] || null; }
    function myActions(wid) { return list('corrective_actions').filter(function (a) { return a.owner_id === wid && (a.status === 'open' || a.status === 'in_progress'); }); }
    function overdue(a) { return a.due_date && a.due_date < today() && a.status !== 'closed' && a.status !== 'done'; }
    function lv(l) { return C.badge(l === 'missing' ? 'expired' : l, C.windows()).replace('Expired / overdue', l === 'missing' ? 'Missing' : 'Expired / overdue'); }

    // Every compliance item for a worker: [{area, label, ok, level, due, href}]
    function compliance(wid) {
      var items = [], rec = recordOf(wid);
      docsToSign(wid).forEach(function (d) { items.push({ area: 'Sign-off', label: 'Sign ' + (DOC_ONE[d.category] || 'document') + ': ' + d.title + ' (v' + (d.version || 1) + ')', ok: false, level: 'expired', href: '#/doc/' + d.id }); });
      list('documents').filter(function (d) { return d.published && d.requires_signoff && inAudience(d, wid) && ackOf('document', d, wid); }).forEach(function (d) { items.push({ area: 'Sign-off', label: d.title, ok: true, level: 'ok', href: '#/doc/' + d.id }); });
      requiredCourses(wid).forEach(function (c) {
        var l = courseLevel(c, wid), r = courseRecord(c, wid);
        items.push({ area: 'Training', label: c.title + (l === 'missing' ? ' — not completed' : r && r.expires_on ? ' — renews ' + r.expires_on : ''), ok: l !== 'missing' && l !== 'expired', level: l === 'missing' ? 'expired' : l, due: r && r.expires_on, href: '#/course/' + c.id });
      });
      var held = ticketsOf(wid);
      requiredTickets().forEach(function (type) {
        var current = held.filter(function (x) { return sameTicketType(x.ticket_type, type) && ticketLevel(x) !== 'expired'; })[0];
        if (!current) {
          var expired = held.filter(function (x) { return sameTicketType(x.ticket_type, type); })[0];
          items.push({ area: 'Ticket', label: type + ' — ' + (expired ? 'expired' : 'none on file'), ok: false, level: 'expired', href: requiredTicketInfo(wid, type).href });
        } else {
          items.push({ area: 'Ticket', label: ticketTypeLabel(current) + (current.expires_on ? ' — expires ' + current.expires_on : ''), ok: true, level: ticketLevel(current), due: current.expires_on, href: '#/ticket/' + current.id });
        }
      });
      if (rec && (rec.licence_class || rec.licence_expiry)) items.push({ area: 'Licence', label: 'Driver licence' + (rec.licence_class ? ' class ' + rec.licence_class : '') + (rec.licence_expiry ? ' — expires ' + rec.licence_expiry : ' — no expiry date'), ok: !!rec.licence_expiry && level(rec.licence_expiry) !== 'expired', level: level(rec.licence_expiry), due: rec.licence_expiry, href: '#/worker/' + wid });
      if (rec && rec.medical_expiry) items.push({ area: 'Licence', label: 'Medical — expires ' + rec.medical_expiry, ok: level(rec.medical_expiry) !== 'expired', level: level(rec.medical_expiry), due: rec.medical_expiry, href: '#/worker/' + wid });
      if (rec && rec.abstract_date) { var ad = addMonths(rec.abstract_date, 12); items.push({ area: 'Licence', label: 'Driver abstract — next due ' + ad, ok: level(ad) !== 'expired', level: level(ad), due: ad, href: '#/worker/' + wid }); }
      var ok = items.filter(function (i) { return i.ok; }).length;
      return { items: items, ok: ok, total: items.length, pct: items.length ? Math.round(100 * ok / items.length) : 100, problems: items.filter(function (i) { return !i.ok; }), soon: items.filter(function (i) { return i.ok && (i.level === 'window1'); }) };
    }
    // Safety-ticket check for the Workers tile: required tickets missing / expired, tickets or licence expiring soon,
    // tickets with no picture or PDF on file, and ticket wallet cards still waiting for the worker's signature.
    function wcSigned(c) { return window.FleetWalletUI ? window.FleetWalletUI.isSigned(c) : c.status === 'fully_signed'; }
    function ticketGaps(wid) {
      var c = compliance(wid), held = ticketsOf(wid), ids = {};
      held.forEach(function (t) { ids[t.id] = 1; });
      var missing = c.problems.filter(function (i) { return i.area === 'Ticket' || i.area === 'Licence'; });
      var soon = c.soon.filter(function (i) { return i.area === 'Ticket' || i.area === 'Licence'; });
      var noPic = held.filter(function (t) { return !(t.photo_paths || []).length && !(t.file_paths || []).length; });
      var unsigned = list('wallet_cards').filter(function (k) { return k.worker_id === wid && k.ticket_id && ids[k.ticket_id] && !wcSigned(k); });
      var n = missing.length + soon.length + noPic.length + unsigned.length;
      var bits = [];
      if (missing.length) bits.push(plural(missing.length, 'missing / expired item'));
      if (soon.length) bits.push(soon.length + ' expiring soon');
      if (noPic.length) bits.push(plural(noPic.length, 'ticket') + ' without a picture');
      if (unsigned.length) bits.push(plural(unsigned.length, 'card') + ' unsigned');
      return { n: n, missing: missing, soon: soon, noPic: noPic, unsigned: unsigned, text: bits.join(' · ') };
    }
    function workerAttention() { return workers().filter(function (w) { return ticketGaps(w.id).n > 0; }); }
    function workersTileHref() {
      var list = workerAttention();
      return !list.length ? '#/workers' : list.length === 1 ? '#/worker/' + list[0].id + '?focus=1' : '#/workers?attention=1';
    }
    function pctBar(p) { return '<span class="pct ' + (p >= 100 ? 'p-ok' : p >= 75 ? 'p-mid' : 'p-low') + '"><span style="width:' + Math.max(4, p) + '%"></span><b>' + p + '%</b></span>'; }

    // ---------- home tiles + nav counts ----------
    // The worker's own ticket to-dos: licence / medical expiring, and required tickets that are missing, expired or expiring (each links to that ticket)
    function ticketTodo(wid) {
      var rec = recordOf(wid), out = [];
      if (rec) [['Licence', rec.licence_expiry], ['Medical', rec.medical_expiry]].forEach(function (x) {
        var l = x[1] && level(x[1]);
        if (l === 'expired' || l === 'window1') out.push({ label: x[0] + (l === 'expired' ? ' expired' : ' expiring'), href: '#/worker/' + wid, level: l });
      });
      requiredTickets().forEach(function (type) {
        var i = requiredTicketInfo(wid, type), sh = ticketTypeShort(type);
        if (i.status === 'Missing') out.push({ label: sh + ' missing', href: i.href, level: 'expired', type: type });
        else if (i.status === 'Expired') out.push({ label: sh + ' expired', href: i.href, level: 'expired', type: type });
        else if (i.status === 'Expiring') out.push({ label: sh + ' expiring', href: i.href, level: 'window1', type: type });
      });
      return out;
    }
    function todo(wid) {
      var tix = ticketTodo(wid);
      var cards = list('wallet_cards').filter(function (c) { return c.worker_id === wid && !wcSigned(c); });
      return { docs: docsToSign(wid), tickets: tix.length, ticketItems: tix, training: coursesDue(wid), bulletins: bulletinsToAck(wid), actions: myActions(wid),
        flha: list('hazard_assessments').filter(function (h) { return h.worker_id === wid && h.status === 'open'; }),
        wallet: cards.length, walletCards: cards };
    }
    // Where a to-do tile goes: the one thing waiting, or the list filtered to what is waiting
    function todoHref(key, t) {
      t = t || todo(me().id);
      var one = function (arr, f) { return arr.length === 1 ? f(arr[0]) : null; };
      switch (key) {
        case 'docs': return one(t.docs, function (d) { return '#/doc/' + d.id; }) || (t.docs.length ? '#/library?need=1' : '#/library?cat=policy');
        case 'bulletins': return one(t.bulletins, function (b) { return '#/bulletin/' + b.id; }) || (t.bulletins.length ? '#/bulletins?need=1' : '#/bulletins');
        case 'training': return one(t.training, function (c) { return '#/course/' + c.id; }) || (t.training.length ? '#/training?need=1' : '#/training');
        case 'tickets': return one(t.ticketItems || [], function (x) { return x.href; }) || (t.tickets ? '#/tickets?mine=1&need=1' : '#/tickets');
        case 'wallet': return one(t.walletCards || [], function (c) { return '#/wallet-cards/' + c.id; }) || '#/wallet-cards';
        case 'actions': return one(t.actions, function (a) { return '#/action/' + a.id; }) || (t.actions.length ? '#/actions?status=open' : '#/actions');
        case 'flha': return one(t.flha, function (h) { return '#/flha/' + h.id; }) || (t.flha.length ? '#/flha' : '#/flha');
      }
      return '#/portal';
    }
    function navCounts() {
      if (!me() || !S()) return {};
      var t = todo(me().id), pol = t.docs.filter(function (d) { return d.category === 'policy'; }).length, proc = t.docs.length - pol;
      var o = { policy: pol, procedure: proc, bulletins: t.bulletins.length, training: t.training.length, tickets: t.tickets, actions: t.actions.length, wallet: t.wallet || 0 };
      if (admin()) {
        o.incidents = list('incidents').filter(function (i) { return i.status !== 'closed'; }).length;
        o.actions = list('corrective_actions').filter(function (a) { return a.status !== 'closed'; }).length;
        o.wallet = list('wallet_cards').filter(function (c) { return !wcSigned(c); }).length;
      }
      o.todo = t.docs.length + t.bulletins.length + t.training.length + t.tickets + t.actions.length + (t.wallet || 0);
      return o;
    }
    var TILE_IC = { 'todo-docs': 'book', 'todo-bulletins': 'megaphone', 'todo-training': 'shield', 'todo-tickets': 'award', 'todo-actions': 'target', 'todo-flha': 'hardhat', 'todo-wallet': 'wallet' };
    function ic(n, cls) { return C.icon ? C.icon(n, cls) : ''; }
    function tile(href, n, label, id, kind) {
      return '<a class="todo-tile ' + (n ? (kind || 't-due') : 't-done') + '" href="' + href + '" id="' + id + '">' + ic(TILE_IC[id] || 'check', 'tile-ic') + '<b>' + (n ? n : '✓') + '</b><span>' + esc(label) + '</span></a>';
    }
    function todoTiles(extra) {
      var t = todo(me().id);
      return '<h2>Things to do</h2><div class="todo-grid" id="todo">' +
        tile(t.docs.length ? '#/doc/' + t.docs[0].id : '#/library?cat=policy', t.docs.length, t.docs.length ? 'Policies to read & sign' : 'Policies signed', 'todo-docs') +
        tile('#/bulletins', t.bulletins.length, t.bulletins.length ? 'Bulletins to acknowledge' : 'Bulletins read', 'todo-bulletins') +
        tile('#/training', t.training.length, t.training.length ? 'Training assigned' : 'Training up to date', 'todo-training') +
        tile('#/tickets', t.tickets, t.tickets ? 'Tickets / licence expiring' : 'Tickets current', 'todo-tickets') +
        (t.actions.length ? tile('#/actions', t.actions.length, 'Corrective actions for you', 'todo-actions') : '') +
        (t.flha.length ? tile('#/flha/' + t.flha[0].id, t.flha.length, 'Open FLHA to close out', 'todo-flha', 't-info') : '') +
        tile('#/wallet-cards', t.wallet, t.wallet ? 'Wallet cards to sign' : 'Wallet cards signed', 'todo-wallet', t.wallet ? 't-due' : 't-done') +
        (extra || '') + '</div>';
    }
    // admin dashboard: safety & people at a glance + people expiries
    function peopleExpiries() {
      var out = [];
      workers().forEach(function (w) {
        compliance(w.id).items.forEach(function (i) { if (i.due && (i.level === 'expired' || i.level === 'window1' || i.level === 'window2')) out.push({ w: w, i: i }); });
      });
      return out.sort(function (a, b) { return C.RANK[a.i.level] - C.RANK[b.i.level] || String(a.i.due).localeCompare(String(b.i.due)); });
    }
    // Tickets / licences tile: dated items that are expired or due within the first window, plus required tickets that are missing or expired with no replacement
    function peopleProblems() {
      var out = peopleExpiries().filter(function (x) { return x.i.level === 'expired' || x.i.level === 'window1'; });
      workers().forEach(function (w) { compliance(w.id).items.forEach(function (i) { if (i.area === 'Ticket' && !i.ok && !i.due) out.push({ w: w, i: i }); }); });
      return out;
    }
    function dashStats() {
      var ws = workers(), comp = ws.map(function (w) { return compliance(w.id); });
      var avg = comp.length ? Math.round(comp.reduce(function (s, c) { return s + c.pct; }, 0) / comp.length) : 100;
      var need = comp.filter(function (c) { return c.pct < 100; }).length;
      var inc = list('incidents').filter(function (i) { return i.status !== 'closed'; });
      var cas = list('corrective_actions').filter(function (a) { return a.status !== 'closed'; });
      var od = cas.filter(overdue);
      var t = todo(me().id);
      var expNow = peopleProblems();
      var expiredN = expNow.filter(function (x) { return x.i.level === 'expired'; }).length;
      var soonN = expNow.filter(function (x) { return x.i.level === 'window1'; }).length;
      var unver = list('tickets').filter(function (x) { return !x.verified; }).length;
      var pplIds = expNow.map(function (x) { return x.w.id; }).filter(function (x, n, a) { return a.indexOf(x) === n; });
      var pplHref = expNow.length === 1 ? expNow[0].i.href : pplIds.length === 1 ? '#/worker/' + pplIds[0] : expNow.length ? '#/tickets?attn=1' : unver ? '#/tickets?verified=0' : '#/compliance';
      var needW = ws.filter(function (w, n) { return comp[n].pct < 100; });
      var compHref = needW.length === 1 ? '#/worker/' + needW[0].id : needW.length ? '#/compliance?need=1' : '#/compliance';
      var incHref = inc.length === 1 ? '#/incident/' + inc[0].id : '#/incidents?status=open';
      var actHref = cas.length === 1 ? '#/action/' + cas[0].id : '#/actions?status=open';
      var mineKeys = [['docs', t.docs.length], ['bulletins', t.bulletins.length], ['training', t.training.length], ['tickets', t.tickets], ['actions', t.actions.length], ['flha', t.flha.length], ['wallet', t.wallet || 0]].filter(function (k) { return k[1]; });
      var mineHref = mineKeys.length === 1 ? todoHref(mineKeys[0][0], t) : '#/portal';
      var mine = t.docs.length + t.bulletins.length + t.training.length + t.tickets + t.actions.length + t.flha.length + (t.wallet || 0);
      var bits = [];
      if (t.docs.length) bits.push('Policy to sign');
      if (t.bulletins.length) bits.push('bulletin to acknowledge');
      if (t.training.length) bits.push('training due');
      if (t.tickets) bits.push('ticket / licence');
      if (t.actions.length) bits.push('corrective action');
      if (t.wallet) bits.push('wallet card to sign');
      var incSub = 'None open';
      if (inc.length) {
        var last = inc.slice().sort(function (a, b) { return String(b.occurred_on || b.created_at || '').localeCompare(String(a.occurred_on || a.created_at || '')); })[0];
        incSub = last && (last.occurred_on || last.title) ? ((last.title ? last.title + (last.occurred_on ? ' · ' + last.occurred_on : '') : last.occurred_on) + ', still open') : inc.length + ' open';
      }
      var ticketSub = (!expNow.length ? 'All current' : ((expiredN ? expiredN + ' expired or missing' : '') + (expiredN && soonN ? ', ' : '') + (soonN ? soonN + ' due ≤ 30 days' : ''))) + (unver ? ' · ' + unver + ' to verify' : '');
      var wAtt = workerAttention();
      return { wkNeed: wAtt.length, wkHref: workersTileHref(), wkNames: wAtt.map(function (w) { return w.name; }), avg: avg, workers: ws.length, need: need, inc: inc.length, incSub: incSub, cas: cas.length, overdue: od.length, tickets: expNow.length, ticketsExp: expiredN, unverified: unver, ticketSub: ticketSub, mine: mine, mineSub: bits.length ? bits.join(', ') : 'You’re caught up', compHref: compHref, incHref: incHref, actHref: actHref, peopleHref: pplHref, mineHref: mineHref };
    }
    function adminDash() {
      var ws = workers(), comp = ws.map(function (w) { return compliance(w.id); }), avg = comp.length ? Math.round(comp.reduce(function (s, c) { return s + c.pct; }, 0) / comp.length) : 100;
      var inc = list('incidents').filter(function (i) { return i.status !== 'closed'; }), cas = list('corrective_actions').filter(function (a) { return a.status !== 'closed'; });
      var od = cas.filter(overdue), exp = peopleExpiries(), t = todo(me().id), mine = t.docs.length + t.bulletins.length + t.training.length + t.tickets;
      var w = C.windows();
      return '<h2 style="margin-top:0">Safety &amp; people</h2><div class="stats" id="safety-stats">' +
        '<a class="stat s-comp" href="#/compliance">' + ic('chart', 'stat-ic') + '<b>' + avg + '%</b>Team compliance</a>' +
        '<a class="stat s-inc" href="#/incidents?status=open" id="tile-incidents">' + ic('siren', 'stat-ic') + '<b>' + inc.length + '</b>Open incidents</a>' +
        '<a class="stat s-ca" href="#/actions" id="tile-actions">' + ic('target', 'stat-ic') + '<b>' + cas.length + '</b>Open corrective actions' + (od.length ? ' · ' + od.length + ' overdue' : '') + '</a>' +
        '<a class="stat s-people" href="#/compliance" id="tile-people">' + ic('award', 'stat-ic') + '<b>' + exp.filter(function (x) { return x.i.level === 'expired' || x.i.level === 'window1'; }).length + '</b>Tickets / licences expired or ≤ ' + w.w1 + ' days</a>' +
        (mine ? '<a class="stat s-mine" href="#/portal">' + ic('checkCircle', 'stat-ic') + '<b>' + mine + '</b>Things for you to do</a>' : '') + '</div>' +
        (exp.length ? '<div class="card table-wrap" id="people-expiries"><b>People expiries</b>' + expTable(exp.slice(0, 12)) + (exp.length > 12 ? '<p><a href="#/compliance">All ' + exp.length + ' →</a></p>' : '') + '</div>' : '');
    }
    function expTable(rows) {
      var w = C.windows();
      return '<table><thead><tr><th>Worker</th><th>Item</th><th>Due</th><th>Status</th></tr></thead><tbody>' + rows.map(function (x) {
        return '<tr class="r-' + x.i.level + '"><td><a href="#/worker/' + x.w.id + '"><b>' + esc(x.w.name) + '</b></a></td><td><a href="' + x.i.href + '">' + esc(x.i.label) + '</a><div class="muted">' + esc(x.i.area) + '</div></td><td class="nw">' + esc(x.i.due || '') +
          '<div class="muted">' + C.ago(C.daysBetween(today(), x.i.due)) + '</div></td><td>' + C.badge(x.i.level, w) + '</td></tr>';
      }).join('') + '</tbody></table>';
    }

    // ---------- shared widgets: signature pads, photo / PDF drafts ----------
    var SIGS = {}, DRAFT = { files: {} };
    function newDraft() { if (C.isRerender()) { SIGS = {}; return; } DRAFT = { files: {} }; SIGS = {}; }   // same-page refresh keeps picked photos / PDFs
    function sigHtml(id, label) {
      return (label ? '<div class="sig-label">' + esc(label) + '</div>' : '') + '<div class="sig-wrap"><canvas id="' + id + '" class="sf-sig" height="160"></canvas><button type="button" class="btn sm sec" data-act="sf-sig-clear" data-sig="' + id + '">Clear</button></div><div class="muted">Sign with your finger (or mouse) above.</div>';
    }
    function initSig(id) {
      var c = document.getElementById(id); if (!c) return;
      var ctx = c.getContext('2d'), drawing = false, last = null, st = SIGS[id] = { signed: false };
      var r = window.devicePixelRatio || 1, w = Math.min(560, (c.parentNode.clientWidth || 300) - 4);
      c.style.width = w + 'px'; c.style.height = '160px'; c.width = w * r; c.height = 160 * r; ctx.setTransform(r, 0, 0, r, 0, 0);
      ctx.lineWidth = 2.2; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#111';
      var pos = function (e) { var b = c.getBoundingClientRect(); return { x: e.clientX - b.left, y: e.clientY - b.top }; };
      c.addEventListener('pointerdown', function (e) { drawing = true; last = pos(e); try { c.setPointerCapture(e.pointerId); } catch (x) { } e.preventDefault(); });
      c.addEventListener('pointermove', function (e) { if (!drawing) return; var p = pos(e); ctx.beginPath(); ctx.moveTo(last.x, last.y); ctx.lineTo(p.x, p.y); ctx.stroke(); last = p; st.signed = true; C.setDirty(true); e.preventDefault(); });
      ['pointerup', 'pointercancel', 'pointerleave'].forEach(function (ev) { c.addEventListener(ev, function () { drawing = false; }); });
      c.addEventListener('sig-restored', function () { st.signed = true; });
    }
    function signed(id) { return !!(SIGS[id] && SIGS[id].signed); }
    function sigBlob(id) { return new Promise(function (res) { document.getElementById(id).toBlob(res, 'image/png'); }); }
    function clearSig(id) { var c = document.getElementById(id); if (c) { c.getContext('2d').clearRect(0, 0, c.width, c.height); if (SIGS[id]) SIGS[id].signed = false; } }
    acts['sf-sig-clear'] = function (el) { clearSig(el.dataset.sig); };

    var MAX_FILE = 10 * 1024 * 1024;
    function fileInput(key, kind, label) {
      var doc = kind === 'doc';
      return '<div class="photo-row"><label class="btn sm sec photo-btn">' + (label || (doc ? '📄 Choose PDF or photo' : '📷 Add photo')) +
        '<input type="file" accept="' + (doc ? 'application/pdf,image/*' : 'image/*') + '"' + (doc ? '' : ' capture="environment"') + ' data-sf-file="' + key + '" data-kind="' + (kind || 'photo') + '" hidden></label>' +
        '<span class="thumbs" id="sf-' + key + '">' + thumbs(key) + '</span></div>';
    }
    function thumbs(key) {
      return (DRAFT.files[key] || []).map(function (f, n) {
        return '<span class="thumb-wrap">' + (f.type === 'application/pdf' ? '<span class="pdf-chip">📄 ' + esc(f.name || 'PDF') + ' <span class="muted">' + Math.round(f.blob.size / 1024) + ' KB</span></span>' : '<img class="thumb" src="' + f.url + '" alt="photo ' + (n + 1) + '">') +
          '<button type="button" class="thumb-x" data-act="sf-file-remove" data-key="' + key + '" data-n="' + n + '">✕</button></span>';
      }).join('');
    }
    function addFile(key, kind, file, after) {
      if (!file) return;
      var one = kind === 'doc', push = function (blob, type) {
        var arr = DRAFT.files[key] = one ? [] : (DRAFT.files[key] || []);
        var entry = { blob: blob, type: type, name: file.name, url: URL.createObjectURL(blob), orig: file };
        arr.push(entry); C.setDirty(true);
        var el = document.getElementById('sf-' + key); if (el) el.innerHTML = thumbs(key);
        if (after) after(entry);
      };
      if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name || '')) {
        if (file.size > MAX_FILE) return C.toast('That PDF is over 10 MB. Please use a smaller file.');
        var copy = file.arrayBuffer ? file.arrayBuffer() : Promise.reject(new Error('Could not read that PDF'));
        return copy.then(function (ab) { push(new Blob([ab], { type: 'application/pdf' }), 'application/pdf'); }).catch(function (e) { C.toast(e.message || 'Could not read that PDF.'); });
      }
      if (!/^image\//.test(file.type)) return C.toast('Please choose a photo or a PDF.');
      C.compressImage(file).then(function (b) { push(b, 'image/jpeg'); }).catch(function (e) { C.toast(e.message); });
    }
    acts['sf-file-remove'] = function (el) { var k = el.dataset.key; (DRAFT.files[k] || []).splice(+el.dataset.n, 1); var e = document.getElementById('sf-' + k); if (e) e.innerHTML = thumbs(k); };
    document.addEventListener('change', function (e) {
      var t = e.target;
      if (t.hasAttribute && t.hasAttribute('data-sf-file')) {
        var form = t.closest && t.closest('form'), key = t.getAttribute('data-sf-file');
        addFile(key, t.dataset.kind, t.files[0], function (entry) {
          if (form && form.getAttribute('data-form') === 'sf-ticket' && key === 'card') ticketOcrRun(form, entry);
        });
        t.value = '';
      }
    });
    function ext(type) { return type === 'application/pdf' ? 'pdf' : type === 'image/png' ? 'png' : 'jpg'; }
    // keep files on this device (they upload with the next sync); returns the storage paths
    function keepFiles(prefix, key) {
      var paths = [], files = DRAFT.files[key] || [];
      return files.reduce(function (p, f, n) {
        return p.then(function () { var path = prefix + '/' + key + '-' + Date.now().toString(36) + '-' + (n + 1) + '.' + ext(f.type); paths.push(path); return S().putFile(path, f.blob); });
      }, Promise.resolve()).then(function () { return paths; });
    }
    function keepSig(path, id) { return sigBlob(id).then(function (b) { return S().putFile(path, b); }).then(function () { return path; }); }
    function signoffBlock(row, compact) {
      if (!admin() || !row || !(row.signoff_path || row.signoff_label || row.signoff_on)) return '';
      var when = row.signoff_on ? String(row.signoff_on).slice(0, 10) : '';
      var label = row.signoff_label || 'Signed off';
      var img = row.signoff_path ? C.photoTag(row.signoff_path, compact ? 'signoff-img sm' : 'signoff-img') : '';
      return '<div class="signoff-block">' + img + '<div class="muted">' + esc(label) + (when ? ' · ' + esc(when) : '') + '</div></div>';
    }
    function fileLinks(paths) {
      return (paths || []).map(function (p) { return /\.pdf$/i.test(p) ? '<a class="btn sm sec" data-file-link="' + esc(p) + '">📄 Open PDF</a>' : C.photoTag(p); }).join(' ');
    }
    function errBox(form, errs) {
      var box = form.querySelector('.sf-errors');
      if (!box) { box = document.createElement('div'); box.className = 'flash err sf-errors'; form.insertBefore(box, form.firstChild); }
      box.innerHTML = '<b>Not saved yet:</b><ul>' + errs.map(function (e) { return '<li>' + esc(e) + '</li>'; }).join('') + '</ul>';
      box.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    function offlineNote() { return C.online() ? '' : ' It is on this device and uploads when you have service.'; }
    function busy(f, text) { var b = f.querySelector('button[type=submit],button:not([type])'); if (b) { b.disabled = true; b.dataset.label = b.textContent; b.textContent = text || 'Saving…'; } return function () { if (b) { b.disabled = false; b.textContent = b.dataset.label; } }; }
    function gpsInto(f) {
      if (!navigator.geolocation) return C.toast('GPS is not available on this device — type the location instead.');
      C.toast('Getting location…');
      navigator.geolocation.getCurrentPosition(function (p) {
        f.elements.latitude.value = p.coords.latitude.toFixed(6); f.elements.longitude.value = p.coords.longitude.toFixed(6);
        if (!f.elements.location.value) f.elements.location.value = 'GPS ' + p.coords.latitude.toFixed(5) + ', ' + p.coords.longitude.toFixed(5);
        C.setDirty(true);
      }, function () { C.toast('Could not get GPS — type the location instead.'); }, { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 });
    }
    acts['sf-gps'] = function (el) { gpsInto(el.closest('form')); };
    function locField(v) { return '<label>Location<span class="loc-row"><input type="text" name="location" value="' + esc(v || '') + '" placeholder="e.g. Nisku yard, Hwy 43 at Valleyview"><button type="button" class="btn sm sec" data-act="sf-gps">📍 GPS</button></span><input type="hidden" name="latitude"><input type="hidden" name="longitude"></label>'; }
    function unitOptions(type) { return [['', '— none —']].concat(C.DB.units.filter(function (u) { return u.status !== 'sold' && (!type || u.type === type); }).sort(function (a, b) { return a.unit_number.localeCompare(b.unit_number, 'en', { numeric: true }); }).map(function (u) { return [u.id, u.unit_number + ' (' + u.type + ')']; })); }
    function workerOptions(empty) { return (empty ? [['', empty]] : []).concat(workers().map(function (w) { return [w.id, w.name]; })); }
    function workerChecks(nm, chosen) {
      return '<div class="check-grid">' + workers().map(function (w) { return '<label class="check"><input type="checkbox" name="' + nm + '" value="' + w.id + '"' + ((chosen || []).indexOf(w.id) >= 0 ? ' checked' : '') + '> ' + esc(w.name) + '</label>'; }).join('') + '</div>';
    }
    function formAll(f, nm) { return Array.prototype.slice.call(f.querySelectorAll('input[name="' + nm + '"]:checked')).map(function (i) { return i.value; }); }
    function audienceFields(item) {
      return '<div class="grid">' + select('Who is this for?', 'audience', AUDIENCE, item.audience || 'all') + '</div><div class="aud-sel"' + (item.audience === 'selected' ? '' : ' hidden') + '><div class="muted">Selected workers:</div>' + workerChecks('assigned_to', item.assigned_to) + '</div>';
    }
    document.addEventListener('change', function (e) {
      var t = e.target; if (t.name === 'audience' && t.form) { var box = t.form.querySelector('.aud-sel'); if (box) box.hidden = t.value !== 'selected'; }
      if (t.name === 'injury' && t.form && t.form.querySelector('.injury-box')) t.form.querySelector('.injury-box').hidden = !t.checked;
      if (t.dataset && t.dataset.hz && t.form) { var row = t.form.querySelector('.hz-ctl[data-for="' + t.dataset.hz + '"]'); if (row) row.hidden = !t.checked; }
      if (t.name === 'ticket_type' && t.form && t.form.elements.title) { t.form.querySelector('.other-title').hidden = t.value !== 'Other'; }
      if ((t.name === 'issued_on' || t.name === 'ticket_type') && t.form && t.form.dataset.form === 'sf-ticket') {
        var f = t.form, m = TICKET_MONTHS[canonTicketType(f.elements.ticket_type.value)], iss = f.elements.issued_on.value, ex = f.elements.expires_on;
        if (m && C.isDate(iss) && (!ex.value || ex.dataset.suggested === ex.value)) { ex.value = addMonths(iss, m); ex.dataset.suggested = ex.value; f.querySelector('.exp-hint').textContent = '(suggested: ' + (m / 12) + ' year' + (m > 12 ? 's' : '') + ' after issue — check the card)'; }
      }
    });
    function audienceFrom(f, d) { return { audience: ['all', 'employee', 'admin', 'selected'].indexOf(d.audience) >= 0 ? d.audience : 'all', assigned_to: d.audience === 'selected' ? formAll(f, 'assigned_to') : [] }; }
    function audienceText(item) { return item.audience === 'selected' ? (item.assigned_to || []).map(name).join(', ') || 'nobody selected' : ({ all: 'Everyone', employee: 'Drivers / employees', admin: 'Admins' }[item.audience] || 'Everyone'); }
    function required(item, wid) { return inAudience(item, wid); }

    // =====================================================================
    // Policies, procedures, forms (library) with versioned read-and-sign
    // =====================================================================
    function docStatus(d) {
      if (!d.requires_signoff) return '<span class="badge b-unknown">For reference</span>';
      if (!required(d, me().id)) return '<span class="badge b-unknown">Not assigned to you</span>';
      var a = ackOf('document', d, me().id);
      return a ? '<span class="badge b-ok">✓ Signed v' + (d.version || 1) + '</span>' : '<span class="badge b-expired">✍ Needs your signature</span>';
    }
    function signCount(d) {
      var need = workers().filter(function (w) { return required(d, w.id); }), done = need.filter(function (w) { return ackOf('document', d, w.id); });
      return { need: need, done: done };
    }
    pages.library = function (q) {
      var cat = DOC_CATS[q.cat] && q.cat !== 'sds' ? q.cat : 'policy', all = docs(cat), A = admin();
      var need = q.need === '1' ? docsToSign(me().id) : null;
      if (need) all = need;
      var tabs = ['policy', 'procedure', 'form', 'other'].map(function (c) { return '<a class="btn sm ' + (c === cat ? '' : 'sec') + '" href="#/library?cat=' + c + '">' + DOC_CATS[c] + '</a>'; }).join('') + '<a class="btn sm sec" href="#/sds">SDS</a>';
      C.layout(DOC_CATS[cat], '<h1>' + (need ? 'To read &amp; sign' : DOC_CATS[cat]) + '</h1>' + (need ? C.tileWhy(plural(need.length, 'document') + ' waiting for your signature.', '#/library?cat=policy', 'Show all policies') : '') + '<div class="actions">' + tabs + (A ? '<a class="btn sm" href="#/doc/new?cat=' + cat + '" id="new-doc">+ New ' + DOC_ONE[cat] + '</a>' : '') + '</div>' +
        (cat === 'policy' ? '<p class="muted">Company safety policies. When a policy changes, a new version is published and everyone it applies to signs again.</p>' : cat === 'procedure' ? '<p class="muted">Safe job procedures (how to do a task safely, step by step).</p>' : '') +
        (all.length ? '<div class="doc-list">' + all.map(function (d) {
          var sc = A && d.requires_signoff ? signCount(d) : null;
          return '<a class="card doc-row" href="#/doc/' + d.id + '" data-doc="' + d.id + '"><div><b>' + esc((d.code ? d.code + ' · ' : '') + d.title) + '</b> <span class="muted">v' + (d.version || 1) + (d.revised_on ? ' · revised ' + esc(d.revised_on) : '') + '</span>' +
            (d.published ? '' : ' <span class="badge b-window2">Draft — not published</span>') + (d.file_path ? ' <span class="muted">📄 PDF</span>' : '') + '</div><div>' + docStatus(d) +
            (sc ? ' <span class="badge ' + (sc.done.length === sc.need.length ? 'b-ok' : 'b-window1') + '">' + sc.done.length + '/' + sc.need.length + ' signed</span>' : '') + stamp(d.id, 'documents') + '</div></a>';
        }).join('') + '</div>' : '<div class="card muted">Nothing here yet.' + (A ? ' Add your first ' + DOC_ONE[cat] + ' with the button above.' : '') + '</div>'));
    };
    pages.doc = function (q, id) {
      var d = get('documents', id); if (!d || (!d.published && !admin())) { C.flash('err', 'That document is not available.'); return C.go('#/library'); }
      if (d.category === 'legislation') return C.go('#/legislation');
      newDraft();
      var A = admin(), mine = d.requires_signoff && required(d, me().id), a = ackOf('document', d, me().id), old = !a && lastAck('document', d, me().id);
      var body = '<div class="card doc-body">' + (d.category === 'sds' ? sdsMeta(d) : '') + (d.body ? '<div class="doc-text">' + nl2br(d.body) + '</div>' : '') +
        '<div class="actions">' + (d.file_path ? '<a class="btn sec" data-file-link="' + esc(d.file_path) + '">📄 Open the PDF</a>' : '') + (d.link_url ? '<a class="btn sec" href="' + esc(d.link_url) + '" target="_blank" rel="noopener">🔗 Open link</a>' : '') + '</div>' +
        (!d.body && !d.file_path && !d.link_url ? '<p class="muted">No content yet.</p>' : '') + '</div>';
      var sign = '';
      if (mine && a) sign = '<div class="card signed-box" id="signed-box">✅ You signed version ' + (d.version || 1) + ' on ' + esc(C.fmtDT(a.signed_at)) + ' as <b>' + esc(a.signer_name || '') + '</b>.' + stamp(a.id, 'acknowledgements') + '</div>';
      else if (mine) sign = '<form class="card sign-card" data-form="sf-sign" data-id="' + d.id + '" id="sign-form"><h2 style="margin-top:0">Read and sign</h2>' +
        (old ? '<div class="flash warn">This ' + DOC_ONE[d.category] + ' changed since you signed version ' + old.version + '. Please read it again and sign version ' + (d.version || 1) + '.</div>' : '') +
        chk('I have read and understand <b>' + esc(d.title) + '</b> (version ' + (d.version || 1) + ') and I will follow it.', 'agree', false) +
        field('Your name *', 'signer_name', me().name, { required: true }) + sigHtml('sig-doc') +
        '<div class="actions"><button class="big">Sign</button></div><p class="muted">Works offline — your signature uploads when you have service.</p></form>';
      var admin_ = '';
      if (A) {
        var sc = signCount(d);
        admin_ = '<h2>Sign-off status — version ' + (d.version || 1) + '</h2><div class="card table-wrap" id="signoff-status">' + (d.requires_signoff ? '<p><b>' + sc.done.length + ' of ' + sc.need.length + '</b> have signed. Applies to: ' + esc(audienceText(d)) + '.</p>' +
          '<table><thead><tr><th>Worker</th><th>Status</th><th>Signed</th></tr></thead><tbody>' + sc.need.map(function (w) {
            var x = ackOf('document', d, w.id), o = !x && lastAck('document', d, w.id);
            return '<tr class="' + (x ? '' : 'r-expired') + '"><td>' + esc(w.name) + '</td><td>' + (x ? '<span class="badge b-ok">Signed</span>' : '<span class="badge b-expired">Not signed</span>' + (o ? ' <span class="muted">(signed v' + o.version + ')</span>' : '')) + '</td><td>' +
              (x ? esc(C.fmtDT(x.signed_at)) + (x.signature_path ? '<div>' + C.photoTag(x.signature_path, 'sig-img') + '</div>' : '') : '') + '</td></tr>';
          }).join('') + '</tbody></table><div class="actions"><button class="btn sm sec" data-act="sf-csv-signoffs" data-id="' + d.id + '">⬇ Export sign-offs CSV</button></div>' : '<p class="muted">This document does not need signatures.</p>') + '</div>' +
          '<div class="actions"><a class="btn" href="#/doc/' + d.id + '/edit">Edit / publish new version</a></div>';
      }
      var cat = d.category === 'sds' ? '#/sds' : '#/library?cat=' + d.category;
      C.layout(d.title, back(cat, DOC_CATS[d.category] || 'Library') + '<h1>' + esc((d.code ? d.code + ' · ' : '') + d.title) + '</h1><p class="muted">' + esc(DOC_CATS[d.category] || '') + ' · version ' + (d.version || 1) + (d.revised_on ? ' · revised ' + esc(d.revised_on) : '') +
        (d.published ? '' : ' · <b>draft (only admins see it)</b>') + '</p>' + body + sign + admin_);
      if (document.getElementById('sig-doc')) initSig('sig-doc');
    };
    forms['sf-sign'] = function (f, dd) {
      var d = get('documents', f.dataset.id); if (!d) return;
      var errs = [];
      if (!dd.agree) errs.push('Tick the box to confirm you read and understand it.');
      if (!str(dd.signer_name)) errs.push('Type your name.');
      if (!signed('sig-doc')) errs.push('Sign with your finger in the box.');
      if (errs.length) return errBox(f, errs);
      var done = busy(f), id = uuid(), path = 'sig/' + me().id + '/' + id + '.png';
      keepSig(path, 'sig-doc').then(function () {
        return S().save('acknowledgements', { id: id, kind: 'document', item_id: d.id, version: d.version || 1, worker_id: me().id, signer_name: str(dd.signer_name), signed_at: new Date().toISOString(), signature_path: path }, 'insert');
      }).then(function () { C.flash('ok', 'Signed: ' + d.title + ' (version ' + (d.version || 1) + ').' + offlineNote()); C.render(); })
        .catch(function (e) { done(); errBox(f, ['Could not save: ' + C.errText(e)]); });
    };
    acts['sf-csv-signoffs'] = function (el) {
      var d = get('documents', el.dataset.id); if (!d) return;
      var rows = workers().filter(function (w) { return required(d, w.id); });
      C.download('signoffs-' + (d.code || d.title).replace(/[^\w-]+/g, '_') + '-v' + (d.version || 1) + '.csv', C.csv(rows, [['Worker', function (w) { return w.name; }], ['Email', function (w) { return w.email; }],
        ['Document', function () { return d.title; }], ['Version', function () { return d.version || 1; }], ['Status', function (w) { return ackOf('document', d, w.id) ? 'Signed' : 'Not signed'; }],
        ['Signed at', function (w) { var a = ackOf('document', d, w.id); return a ? C.fmtDT(a.signed_at) : ''; }], ['Signed as', function (w) { var a = ackOf('document', d, w.id); return a ? a.signer_name : ''; }]]), 'text/csv;charset=utf-8');
    };
    pages.docForm = function (q, id) {
      if (!admin()) return C.denied();
      var d = id ? get('documents', id) : null; if (id && !d) return C.go('#/library');
      if (d && d.category === 'legislation') return C.go('#/legislation/' + d.id + '/edit');
      newDraft();
      var cat = d ? d.category : (DOC_CATS[q.cat] ? q.cat : 'policy'), isNew = !d; d = d || { category: cat, version: 1, published: true, requires_signoff: cat === 'policy' || cat === 'procedure', audience: 'all' };
      C.layout(isNew ? 'New ' + DOC_ONE[cat] : 'Edit ' + d.title, back(isNew ? (cat === 'sds' ? '#/sds' : '#/library?cat=' + cat) : '#/doc/' + d.id, 'Back') + '<h1>' + (isNew ? 'New ' + DOC_ONE[cat] : 'Edit: ' + esc(d.title)) + '</h1>' +
        '<form class="card" data-form="sf-doc" data-id="' + (isNew ? '' : d.id) + '"><div class="grid">' + select('Type', 'category', Object.keys(DOC_CATS).map(function (k) { return [k, DOC_ONE[k].replace(/^\w/, function (c) { return c.toUpperCase(); })]; }), cat) +
        field('Title *', 'title', d.title, { required: true }) + field('Code / number', 'code', d.code, { placeholder: 'e.g. POL-004' }) + field('Revised on', 'revised_on', d.revised_on || C.today(), { type: 'date' }) + '</div>' +
        '<div class="sds-only grid"' + (cat === 'sds' ? '' : ' hidden') + '>' + field('Product', 'product', d.product) + field('Supplier / manufacturer', 'supplier', d.supplier) + field('SDS revision date', 'sds_revision', d.sds_revision, { type: 'date' }) + '</div>' +
        field('Text', 'body', d.body, { type: 'textarea', placeholder: 'Paste the policy or procedure text here (optional if you attach a PDF).' }) +
        '<div class="grid">' + field('Link (optional)', 'link_url', d.link_url, { type: 'url', placeholder: 'https://…' }) + '</div>' +
        '<label>PDF (max 10 MB)' + (d.file_path ? ' <span class="hint">current: <a data-file-link="' + esc(d.file_path) + '">open</a> — choose a new file to replace it</span>' : '') + '</label>' + fileInput('pdf', 'doc', '📄 Choose PDF') +
        chk('People must read and sign it', 'requires_signoff', d.requires_signoff) + audienceFields(d) +
        chk('Published (workers can see it)', 'published', d.published) +
        (isNew ? '' : chk('<b>This is a new version</b> — everyone it applies to must sign again (now version ' + ((d.version || 1) + 1) + ')', 'new_version', false)) +
        '<div class="actions"><button>Save</button></div></form>' +
        (isNew ? '' : '<div class="card"><b>Remove</b><p class="muted">Removes it from the library for everyone. Signatures already collected are kept.</p><button class="danger" data-act="sf-del" data-t="documents" data-id="' + d.id + '" data-name="' + esc(d.title || 'document') + '" data-back="' + (cat === 'sds' ? '#/sds' : '#/library?cat=' + cat) + '">Delete</button></div>'));
      var sel = document.querySelector('[data-form=sf-doc] [name=category]'); if (sel) sel.addEventListener('change', function () { document.querySelector('.sds-only').hidden = sel.value !== 'sds'; });
    };
    forms['sf-doc'] = function (f, dd) {
      if (!admin()) return;
      var old = f.dataset.id ? get('documents', f.dataset.id) : null, errs = [];
      if (!str(dd.title)) errs.push('Enter a title.');
      if (errs.length) return errBox(f, errs);
      var id = old ? old.id : uuid(), row = Object.assign({}, old || {}, {
        id: id, category: DOC_CATS[dd.category] ? dd.category : 'policy', title: str(dd.title), code: str(dd.code), body: str(dd.body), link_url: str(dd.link_url), revised_on: dt(dd.revised_on),
        product: str(dd.product), supplier: str(dd.supplier), sds_revision: dt(dd.sds_revision), requires_signoff: !!dd.requires_signoff, published: !!dd.published,
        version: old ? (old.version || 1) + (dd.new_version ? 1 : 0) : 1, created_by: old ? old.created_by : me().id
      }, audienceFrom(f, dd));
      var done = busy(f);
      keepFiles('docs/' + id, 'pdf').then(function (paths) { if (paths.length) row.file_path = paths[0]; return S().save('documents', row); })
        .then(function () { C.flash('ok', (old ? 'Saved' : 'Added') + ': ' + row.title + (dd.new_version ? ' — now version ' + row.version + '; everyone it applies to must sign again.' : '.') + offlineNote()); C.go('#/doc/' + id); })
        .catch(function (e) { done(); errBox(f, ['Could not save: ' + C.errText(e)]); });
    };
    acts['sf-del'] = function (el) {
      var t = el.dataset.t, id = el.dataset.id, row = t && id ? get(t, id) : null;
      var label = el.dataset.name || (row && (row.title || row.topic || row.job || row.ticket_type || row.product)) || 'this item';
      if (!confirm('Delete "' + label + '"?')) return;
      var files = [];
      if (row) ['photo_paths', 'attachment_paths', 'file_paths'].forEach(function (k) { (row[k] || []).forEach(function (p) { files.push(p); }); });
      if (row && row.signature_path) files.push(row.signature_path);
      if (row && row.attachment_path) files.push(row.attachment_path);
      S().remove(t, id).then(function () { return S().removeFiles ? S().removeFiles(files) : Promise.resolve(); }).then(function () { C.flash('ok', 'Deleted.'); C.go(el.dataset.back || '#/'); });
    };

    // ---------- SDS library (WHMIS 2015) ----------
    function sdsMeta(d) {
      var age = d.sds_revision ? C.daysBetween(d.sds_revision, today()) : null;
      return '<dl class="kv">' + (d.product ? '<dt>Product</dt><dd>' + esc(d.product) + '</dd>' : '') + (d.supplier ? '<dt>Supplier</dt><dd>' + esc(d.supplier) + '</dd>' : '') +
        '<dt>SDS revision</dt><dd>' + esc(d.sds_revision || 'not entered') + (age != null && age > 3 * 365 ? ' <span class="badge b-window1">over 3 years old — ask the supplier for the latest version</span>' : '') + '</dd></dl>';
    }
    pages.sds = function (q) {
      var s = (q.s || '').toLowerCase(), all = docs('sds').filter(function (d) { return !s || [d.title, d.product, d.supplier, d.code].join(' ').toLowerCase().indexOf(s) >= 0; });
      var withFile = docs('sds').filter(function (d) { return d.file_path; }), here = withFile.filter(function (d) { return S().files[d.file_path]; }).length;
      C.layout('Safety data sheets', '<h1>Safety data sheets (SDS)</h1><p class="muted">WHMIS 2015: every hazardous product used at work needs a current SDS that workers can get to quickly — even with no service. Save them on this device below.</p>' +
        '<form class="filters card" data-form="sf-sds-search"><label>Search product / supplier<input type="search" name="s" value="' + esc(q.s || '') + '" placeholder="e.g. diesel, DEF, antifreeze"></label><button class="sm">Search</button>' +
        (admin() ? '<a class="btn sm" href="#/doc/new?cat=sds" id="new-sds">+ Add SDS</a>' : '') + '</form>' +
        '<div class="actions"><button class="btn sm sec" data-act="sf-sds-offline" id="sds-offline">⬇ Save all SDS on this device (' + here + '/' + withFile.length + ' saved)</button></div>' +
        (all.length ? '<div class="card table-wrap"><table><thead><tr><th>Product</th><th class="hide-sm">Supplier</th><th>Revision</th><th></th></tr></thead><tbody>' + all.map(function (d) {
          var old = d.sds_revision && C.daysBetween(d.sds_revision, today()) > 3 * 365;
          return '<tr><td><a href="#/doc/' + d.id + '"><b>' + esc(d.product || d.title) + '</b></a>' + (d.product && d.title !== d.product ? '<div class="muted">' + esc(d.title) + '</div>' : '') + (d.published ? '' : ' <span class="badge b-window2">Draft</span>') + '</td><td class="hide-sm">' + esc(d.supplier || '') + '</td><td>' + esc(d.sds_revision || '—') + (old ? ' <span class="badge b-window1">check for newer</span>' : '') + '</td><td>' +
            (d.file_path ? '<a class="btn sm sec" data-file-link="' + esc(d.file_path) + '">📄 Open</a>' : '') + '</td></tr>';
        }).join('') + '</tbody></table></div>' : '<div class="card muted">No safety data sheets' + (s ? ' match “' + esc(q.s) + '”' : ' yet') + '.</div>'));
    };
    forms['sf-sds-search'] = function (f, d) { C.go('#/sds' + (str(d.s) ? '?s=' + encodeURIComponent(d.s) : '')); };

    // ---------- Legislation (official government pages) ----------
    var LEG_JUR = [['canada', 'Canada (federal)'], ['alberta', 'Alberta'], ['bc', 'British Columbia']];
    var LEG_ORDER = { canada: 0, alberta: 1, bc: 2 };
    function legLabel(j) { for (var i = 0; i < LEG_JUR.length; i++) if (LEG_JUR[i][0] === j) return LEG_JUR[i][1]; return 'Other'; }
    function legDocs() {
      return list('documents').filter(function (d) { return d.category === 'legislation' && (d.published || admin()); })
        .sort(function (a, b) {
          var ja = LEG_ORDER[a.jurisdiction] != null ? LEG_ORDER[a.jurisdiction] : 9, jb = LEG_ORDER[b.jurisdiction] != null ? LEG_ORDER[b.jurisdiction] : 9;
          return ja - jb || String(a.title || '').localeCompare(String(b.title || ''), 'en', { numeric: true });
        });
    }
    pages.legislation = function (q) {
      var s = (q.s || '').toLowerCase(), A = admin();
      var all = legDocs().filter(function (d) { return !s || [d.title, d.body, d.jurisdiction, legLabel(d.jurisdiction)].join(' ').toLowerCase().indexOf(s) >= 0; });
      var groups = [], seen = {};
      all.forEach(function (d) {
        var key = d.jurisdiction || 'other';
        if (!seen[key]) { seen[key] = { key: key, label: legLabel(d.jurisdiction), rows: [] }; groups.push(seen[key]); }
        seen[key].rows.push(d);
      });
      C.layout('Legislation', '<h1>Legislation</h1><p class="muted">Official government pages for federal, Alberta, and British Columbia rules that apply to this fleet. Titles open the official page in a new tab.</p>' +
        '<form class="filters card" data-form="sf-leg-search"><label>Search<input type="search" name="s" value="' + esc(q.s || '') + '" placeholder="e.g. hours of service, TDG, OHS"></label><button class="sm">Search</button>' +
        (A ? '<a class="btn sm" href="#/legislation/new" id="new-leg">+ Add legislation</a>' : '') + '</form>' +
        (groups.length ? groups.map(function (g) {
          return '<h2>' + esc(g.label) + '</h2><div class="doc-list">' + g.rows.map(function (d) {
            var href = d.link_url ? esc(d.link_url) : '';
            var title = href ? '<a href="' + href + '" target="_blank" rel="noopener"><b>' + esc(d.title) + '</b></a>' : '<b>' + esc(d.title) + '</b>';
            return '<div class="card doc-row" data-leg="' + d.id + '"><div>' + title + (d.body ? '<div class="muted">' + esc(d.body) + '</div>' : '') +
              (d.published ? '' : ' <span class="badge b-window2">Draft — not published</span>') + '</div><div>' +
              (A ? '<a class="btn sm sec" href="#/legislation/' + d.id + '/edit">Edit</a>' : '') + stamp(d.id, 'documents') + '</div></div>';
          }).join('') + '</div>';
        }).join('') : '<div class="card muted">No legislation' + (s ? ' matches “' + esc(q.s) + '”' : ' yet') + '.</div>'));
    };
    forms['sf-leg-search'] = function (f, d) { C.go('#/legislation' + (str(d.s) ? '?s=' + encodeURIComponent(d.s) : '')); };
    pages.legislationForm = function (q, id) {
      if (!admin()) return C.denied();
      var d = id ? get('documents', id) : null; if (id && (!d || d.category !== 'legislation')) return C.go('#/legislation');
      var isNew = !d; d = d || { jurisdiction: 'alberta', published: true };
      C.layout(isNew ? 'New legislation' : 'Edit ' + d.title, back('#/legislation', 'Legislation') + '<h1>' + (isNew ? 'Add legislation' : 'Edit: ' + esc(d.title)) + '</h1>' +
        '<form class="card" data-form="sf-leg" data-id="' + (isNew ? '' : d.id) + '"><div class="grid">' +
        field('Title *', 'title', d.title, { required: true }) +
        select('Jurisdiction', 'jurisdiction', LEG_JUR, d.jurisdiction || 'alberta') +
        field('Official URL *', 'link_url', d.link_url, { type: 'url', required: true, placeholder: 'https://…' }) + '</div>' +
        field('Short note (optional)', 'body', d.body, { type: 'textarea', placeholder: 'Optional note. Do not put prices here.' }) +
        '<div class="actions"><button>Save</button></div></form>' +
        (isNew ? '' : '<div class="card"><b>Remove</b><p class="muted">Removes this link for everyone.</p><button class="danger" data-act="sf-del" data-t="documents" data-id="' + d.id + '" data-name="' + esc(d.title || 'legislation') + '" data-back="#/legislation">Delete</button></div>'));
    };
    forms['sf-leg'] = function (f, dd) {
      if (!admin()) return;
      var old = f.dataset.id ? get('documents', f.dataset.id) : null, errs = [];
      var title = str(dd.title), url = str(dd.link_url), jur = str(dd.jurisdiction);
      if (!title) errs.push('Enter a title.');
      if (!url || !/^https:\/\//i.test(url)) errs.push('Enter an official https:// URL.');
      if (!LEG_ORDER.hasOwnProperty(jur)) errs.push('Choose Canada, Alberta, or British Columbia.');
      if (errs.length) return errBox(f, errs);
      var id = old ? old.id : uuid();
      var row = Object.assign({}, old || {}, {
        id: id, category: 'legislation', title: title, body: str(dd.body), link_url: url, jurisdiction: jur,
        published: true, requires_signoff: false, audience: 'all', assigned_to: [], version: old ? (old.version || 1) : 1,
        created_by: old ? old.created_by : me().id
      });
      var done = busy(f);
      S().save('documents', row).then(function () {
        C.flash('ok', (old ? 'Saved' : 'Added') + ': ' + row.title + '.' + offlineNote()); C.go('#/legislation');
      }).catch(function (e) { done(); errBox(f, ['Could not save: ' + C.errText(e)]); });
    };
    acts['sf-sds-offline'] = function () {
      if (C.needOnline()) return;
      var ds = docs('sds').filter(function (d) { return d.file_path; }), n = 0;
      C.toast('Saving ' + ds.length + ' SDS on this device…');
      ds.reduce(function (p, d) { return p.then(function () { return S().fileUrl(d.file_path).then(function (u) { if (u) n++; }); }); }, Promise.resolve())
        .then(function () { C.flash('ok', n + ' of ' + ds.length + ' safety data sheets are saved on this device and open without service.'); C.render(); });
    };

    // =====================================================================
    // Bulletins with acknowledgement (read receipts)
    // =====================================================================
    var PRIO = { info: ['Info', 'b-unknown'], important: ['Important', 'b-window1'], urgent: ['URGENT', 'b-expired'] };
    function prio(p) { var x = PRIO[p] || PRIO.info; return '<span class="badge ' + x[1] + '">' + x[0] + '</span>'; }
    pages.bulletins = function (q) {
      var A = admin(), all = A ? list('bulletins').sort(function (a, b) { return String(b.published_at || b.created_at).localeCompare(String(a.published_at || a.created_at)); }) : liveBulletins();
      var need = q && q.need === '1'; if (need) all = bulletinsToAck(me().id);
      C.layout('Bulletins', '<h1>Bulletins</h1>' + (need ? C.tileWhy(plural(all.length, 'bulletin') + ' waiting for you to acknowledge.', '#/bulletins', 'Show all bulletins') : '') + (A ? '<div class="actions"><a class="btn" href="#/bulletin/new" id="new-bulletin">+ New bulletin</a></div>' : '') +
        (all.length ? all.map(function (b) {
          var need = b.requires_ack && inAudience(b, me().id) && !ackOf('bulletin', b, me().id), rc = A ? workers().filter(function (w) { return inAudience(b, w.id); }) : [];
          return '<a class="card doc-row' + (need ? ' needs' : '') + '" href="#/bulletin/' + b.id + '" data-bulletin="' + b.id + '"><div>' + prio(b.priority) + ' <b>' + esc(b.title) + '</b>' + (b.published ? '' : ' <span class="badge b-window2">Draft</span>') +
            '<div class="muted">' + esc(b.published_at ? C.fmtDT(b.published_at) : '') + (b.expires_on ? ' · until ' + esc(b.expires_on) : '') + '</div></div><div>' +
            (need ? '<span class="badge b-expired">Please acknowledge</span>' : b.requires_ack && inAudience(b, me().id) ? '<span class="badge b-ok">✓ Read</span>' : '') +
            (A && b.requires_ack ? ' <span class="badge b-unknown">' + rc.filter(function (w) { return ackOf('bulletin', b, w.id); }).length + '/' + rc.length + ' read</span>' : '') + '</div></a>';
        }).join('') : '<div class="card muted">No bulletins right now.</div>'));
    };
    pages.bulletin = function (q, id) {
      var b = get('bulletins', id); if (!b || (!b.published && !admin())) return C.go('#/bulletins');
      var a = ackOf('bulletin', b, me().id), need = b.requires_ack && inAudience(b, me().id) && !a, A = admin();
      var rc = A ? workers().filter(function (w) { return inAudience(b, w.id); }) : [];
      C.layout(b.title, back('#/bulletins', 'Bulletins') + '<h1>' + prio(b.priority) + ' ' + esc(b.title) + '</h1><p class="muted">' + esc(b.published_at ? 'Published ' + C.fmtDT(b.published_at) : 'Draft') + (b.expires_on ? ' · shown until ' + esc(b.expires_on) : '') + '</p>' +
        '<div class="card doc-text">' + nl2br(b.body) + (b.attachment_path ? '<div class="actions">' + fileLinks([b.attachment_path]) + '</div>' : '') + '</div>' +
        (need ? '<div class="card"><button class="big" data-act="sf-ack-bulletin" data-id="' + b.id + '" id="ack-bulletin">✓ I have read and understand this</button></div>' : a ? '<div class="card signed-box">✅ You acknowledged this on ' + esc(C.fmtDT(a.signed_at)) + '.' + stamp(a.id, 'acknowledgements') + '</div>' : '') +
        (A ? '<h2>Read receipts</h2><div class="card table-wrap" id="read-receipts"><table><tbody>' + rc.map(function (w) { var x = ackOf('bulletin', b, w.id); return '<tr class="' + (x ? '' : 'r-window1') + '"><td>' + esc(w.name) + '</td><td>' + (x ? '<span class="badge b-ok">Read ' + esc(C.fmtDT(x.signed_at)) + '</span>' : '<span class="badge b-window1">Not yet</span>') + '</td></tr>'; }).join('') + '</tbody></table></div>' +
          '<div class="actions"><a class="btn" href="#/bulletin/' + b.id + '/edit">Edit</a></div>' : ''));
    };
    acts['sf-ack-bulletin'] = function (el) {
      var b = get('bulletins', el.dataset.id); if (!b) return;
      el.disabled = true;
      S().save('acknowledgements', { kind: 'bulletin', item_id: b.id, version: 1, worker_id: me().id, signer_name: me().name, signed_at: new Date().toISOString() }, 'insert')
        .then(function () { C.flash('ok', 'Thanks — bulletin acknowledged.' + offlineNote()); C.render(); });
    };
    pages.bulletinForm = function (q, id) {
      if (!admin()) return C.denied();
      var b = id ? get('bulletins', id) : null; if (id && !b) return C.go('#/bulletins');
      newDraft(); var isNew = !b; b = b || { priority: 'important', requires_ack: true, published: true, audience: 'all' };
      C.layout(isNew ? 'New bulletin' : 'Edit bulletin', back('#/bulletins', 'Bulletins') + '<h1>' + (isNew ? 'New bulletin' : 'Edit bulletin') + '</h1><form class="card" data-form="sf-bulletin" data-id="' + (isNew ? '' : b.id) + '"><div class="grid">' +
        field('Title *', 'title', b.title, { required: true }) + select('Priority', 'priority', [['info', 'Info'], ['important', 'Important'], ['urgent', 'Urgent']], b.priority) + field('Show until (optional)', 'expires_on', b.expires_on, { type: 'date' }) + '</div>' +
        field('Message *', 'body', b.body, { type: 'textarea', required: true }) + '<label>Attachment (photo or PDF, optional)</label>' + fileInput('att', 'doc') +
        chk('Workers must acknowledge it', 'requires_ack', b.requires_ack) + audienceFields(b) + chk('Published', 'published', b.published) + '<div class="actions"><button>Save</button></div></form>' +
        (isNew ? '' : '<div class="card"><button class="danger" data-act="sf-del" data-t="bulletins" data-id="' + b.id + '" data-name="' + esc(b.title || 'bulletin') + '" data-back="#/bulletins" id="sf-bulletin-delete">Delete</button></div>'));
    };
    forms['sf-bulletin'] = function (f, d) {
      if (!admin()) return;
      var old = f.dataset.id ? get('bulletins', f.dataset.id) : null;
      if (!str(d.title) || !str(d.body)) return errBox(f, ['A title and a message are needed.']);
      var id = old ? old.id : uuid(), pub = !!d.published;
      var row = Object.assign({}, old || {}, { id: id, title: str(d.title), body: str(d.body), priority: PRIO[d.priority] ? d.priority : 'info', expires_on: dt(d.expires_on), requires_ack: !!d.requires_ack, published: pub,
        published_at: pub ? (old && old.published_at) || new Date().toISOString() : (old ? old.published_at : null), created_by: old ? old.created_by : me().id }, audienceFrom(f, d));
      var done = busy(f);
      keepFiles('docs/' + id, 'att').then(function (p) { if (p.length) row.attachment_path = p[0]; return S().save('bulletins', row); })
        .then(function () { C.flash('ok', 'Bulletin saved.' + offlineNote()); C.go('#/bulletin/' + id); }).catch(function (e) { done(); errBox(f, ['Could not save: ' + C.errText(e)]); });
    };

    // =====================================================================
    // Safety meetings / toolbox talks with attendee sign-in
    // =====================================================================
    var ATT = []; // sign-ins collected on the form on screen: {worker_id, name, blob, url}
    pages.meetings = function () {
      var all = list('meetings').sort(function (a, b) { return String(b.held_at).localeCompare(String(a.held_at)); });
      C.layout('Safety meetings', '<h1>Safety meetings &amp; toolbox talks</h1><div class="actions"><a class="btn" href="#/meeting/new" id="new-meeting">+ New meeting / toolbox talk</a></div>' +
        (all.length ? '<div class="card table-wrap"><table><thead><tr><th>Date</th><th>Topic</th><th class="hide-sm">Led by</th><th>Attendees</th></tr></thead><tbody>' + all.map(function (m) {
          return '<tr><td>' + esc(C.fmtDT(m.held_at)) + '</td><td><a href="#/meeting/' + m.id + '"><b>' + esc(m.topic) + '</b></a><div class="muted">' + esc(MEET_TYPES[m.meeting_type] || '') + (m.location ? ' · ' + esc(m.location) : '') + '</div>' + stamp(m.id, 'meetings') + '</td><td class="hide-sm">' + esc(m.leader_name || name(m.leader_id)) + '</td><td>' + (m.attendees || []).length + '</td></tr>';
        }).join('') + '</tbody></table></div>' : '<div class="card muted">No meetings recorded yet.</div>'));
    };
    function attendeeWidget() {
      return '<div class="card" id="attendees"><h2 style="margin-top:0">Attendee sign-in</h2><p class="muted">Pass the phone around: each person picks their name (or types it for visitors), signs, and taps “Add signature”.</p>' +
        '<div id="att-list">' + attList() + '</div><div class="grid">' + select('Worker', 'att_worker', workerOptions('— visitor / not listed —'), '') + field('…or name (visitor)', 'att_name', '') + '</div>' +
        sigHtml('sig-att') + '<div class="actions"><button type="button" class="btn sec" data-act="sf-att-add" id="att-add">＋ Add signature</button></div></div>';
    }
    function attList() {
      return ATT.length ? '<ol class="att-list">' + ATT.map(function (a, n) { return '<li><img class="sig-img sm" src="' + a.url + '" alt="signature"> ' + esc(a.name) + ' <button type="button" class="btn sm sec" data-act="sf-att-remove" data-n="' + n + '">Remove</button></li>'; }).join('') + '</ol>' : '<p class="muted" id="att-none">No one has signed in yet.</p>';
    }
    acts['sf-att-add'] = function (el) {
      var f = el.closest('form'), wid = f.elements.att_worker.value, nm = wid ? name(wid) : str(f.elements.att_name.value);
      if (!nm) return C.toast('Pick a worker or type a name first.');
      if (!signed('sig-att')) return C.toast('Sign in the box first.');
      if (wid && ATT.some(function (a) { return a.worker_id === wid; })) return C.toast(nm + ' already signed in.');
      sigBlob('sig-att').then(function (b) {
        ATT.push({ worker_id: wid || null, name: nm, blob: b, url: URL.createObjectURL(b) }); C.setDirty(true);
        document.getElementById('att-list').innerHTML = attList(); clearSig('sig-att'); f.elements.att_worker.value = ''; f.elements.att_name.value = '';
        C.toast(nm + ' signed in.');
      });
    };
    acts['sf-att-remove'] = function (el) { ATT.splice(+el.dataset.n, 1); document.getElementById('att-list').innerHTML = attList(); };
    function saveAttendees(mid) {
      return ATT.reduce(function (p, a) {
        return p.then(function (out) { var path = 'meetings/' + mid + '/sig-' + uuid().slice(0, 8) + '.png'; return S().putFile(path, a.blob).then(function () { out.push({ worker_id: a.worker_id, name: a.name, signature_path: path, signed_at: new Date().toISOString() }); return out; }); });
      }, Promise.resolve([]));
    }
    pages.meetingNew = function () {
      newDraft(); ATT = [];
      C.layout('New meeting', back('#/meetings', 'Safety meetings') + '<h1>New safety meeting / toolbox talk</h1><form data-form="sf-meeting"><div class="card"><div class="grid">' +
        select('Type', 'meeting_type', Object.keys(MEET_TYPES).map(function (k) { return [k, MEET_TYPES[k]]; }), 'toolbox') + field('Date and time', 'held_at', nowLocal(), { type: 'datetime-local', required: true }) +
        '<label>Topic *<input name="topic" list="topics" required placeholder="Pick or type a topic"><datalist id="topics">' + TOPICS.map(function (t) { return '<option value="' + esc(t) + '">'; }).join('') + '</datalist></label>' +
        field('Location', 'location', '') + select('Led by', 'leader_id', workerOptions(), me().id) + '</div>' +
        field('What was discussed', 'notes', '', { type: 'textarea', placeholder: 'Key points, questions raised, reminders' }) + field('Hazards / concerns raised and actions', 'hazards_discussed', '', { type: 'textarea' }) +
        '<label>Attachments (photos or a PDF handout)</label>' + fileInput('att', 'photo', '📷 Add photo') + fileInput('handout', 'doc', '📄 Add PDF handout') + '</div>' +
        attendeeWidget() + '<div class="actions"><button class="big">Save meeting</button><a class="btn sec" href="#/meetings">Cancel</a></div></form>');
      initSig('sig-att');
    };
    forms['sf-meeting'] = function (f, d) {
      var errs = [], when = new Date(d.held_at);
      if (!str(d.topic)) errs.push('Enter the topic.'); if (isNaN(when)) errs.push('Enter the date and time.');
      if (signed('sig-att')) errs.push('There is a signature in the box that was not added — tap “Add signature” (or Clear) first.');
      if (!ATT.length) errs.push('At least one person needs to sign in.');
      if (errs.length) return errBox(f, errs);
      var id = uuid(), done = busy(f), paths = [];
      keepFiles('meetings/' + id, 'att').then(function (p) { paths = p; return keepFiles('meetings/' + id, 'handout'); }).then(function (p) { paths = paths.concat(p); return saveAttendees(id); }).then(function (att) {
        return S().save('meetings', { id: id, meeting_type: MEET_TYPES[d.meeting_type] ? d.meeting_type : 'toolbox', held_at: when.toISOString(), topic: str(d.topic), location: str(d.location), leader_id: d.leader_id || null,
          leader_name: d.leader_id ? name(d.leader_id) : null, notes: str(d.notes), hazards_discussed: str(d.hazards_discussed), attachment_paths: paths, attendees: att, created_by: me().id });
      }).then(function () { ATT = []; C.flash('ok', 'Meeting saved.' + offlineNote()); C.go('#/meeting/' + id); }).catch(function (e) { done(); errBox(f, ['Could not save: ' + C.errText(e)]); });
    };
    pages.meeting = function (q, id) {
      var m = get('meetings', id); if (!m) return C.go('#/meetings');
      newDraft(); ATT = [];
      var canAdd = admin() || m.created_by === me().id;
      C.layout(m.topic, back('#/meetings', 'Safety meetings') + '<h1>' + esc(m.topic) + '</h1><div class="card"><dl class="kv"><dt>Type</dt><dd>' + esc(MEET_TYPES[m.meeting_type] || '') + '</dd><dt>When</dt><dd>' + esc(C.fmtDT(m.held_at)) + '</dd>' +
        (m.location ? '<dt>Where</dt><dd>' + esc(m.location) + '</dd>' : '') + '<dt>Led by</dt><dd>' + esc(m.leader_name || name(m.leader_id)) + '</dd></dl>' + stamp(m.id, 'meetings') +
        (m.notes ? '<h2>Discussed</h2><div class="doc-text">' + nl2br(m.notes) + '</div>' : '') + (m.hazards_discussed ? '<h2>Hazards / concerns and actions</h2><div class="doc-text">' + nl2br(m.hazards_discussed) + '</div>' : '') +
        ((m.attachment_paths || []).length ? '<h2>Attachments</h2><div class="actions">' + fileLinks(m.attachment_paths) + '</div>' : '') + '</div>' +
        '<h2>Attendance (' + (m.attendees || []).length + ')</h2><div class="card"><table><tbody>' + (m.attendees || []).map(function (a) { return '<tr><td>' + esc(a.name) + (a.worker_id ? '' : ' <span class="muted">(visitor)</span>') + '</td><td>' + (a.signature_path ? C.photoTag(a.signature_path, 'sig-img sm') : '') + '</td><td class="muted">' + esc(C.fmtDT(a.signed_at)) + '</td></tr>'; }).join('') + '</tbody></table></div>' +
        (canAdd ? '<form data-form="sf-meeting-add" data-id="' + m.id + '">' + attendeeWidget() + '<div class="actions"><button>Save new sign-ins</button></div></form>' : '') +
        ((admin() || m.created_by === me().id) ? '<div class="actions">' + (admin() ? '<a class="btn sec" href="#/action/new?src=meeting&sid=' + m.id + '">+ Corrective action from this meeting</a><button class="btn sec" onclick="window.print()">🖨 Print</button>' : '') + '<button type="button" class="btn sec danger" data-act="sf-del" data-t="meetings" data-id="' + m.id + '" data-name="' + esc(m.topic || 'meeting') + '" data-back="#/meetings" id="sf-meeting-delete">Delete</button></div>' : ''));
      if (canAdd) initSig('sig-att');
    };
    forms['sf-meeting-add'] = function (f) {
      var m = get('meetings', f.dataset.id); if (!m) return;
      if (signed('sig-att')) return errBox(f, ['Tap “Add signature” (or Clear) for the signature in the box first.']);
      if (!ATT.length) return errBox(f, ['No new sign-ins to save.']);
      var done = busy(f);
      saveAttendees(m.id).then(function (att) { var cur = get('meetings', m.id) || m; return S().save('meetings', Object.assign({}, cur, { attendees: (cur.attendees || []).concat(att) })); })
        .then(function () { ATT = []; C.flash('ok', 'Sign-ins saved.' + offlineNote()); C.render(); }).catch(function (e) { done(); errBox(f, ['Could not save: ' + C.errText(e)]); });
    };

    // =====================================================================
    // Field-level hazard assessment (FLHA)
    // =====================================================================
    pages.flhaList = function () {
      var all = list('hazard_assessments').filter(function (h) { return admin() || h.worker_id === me().id; }).sort(function (a, b) { return String(b.done_at).localeCompare(String(a.done_at)); });
      C.layout('Hazard assessments', '<h1>Hazard assessments (FLHA)</h1><p class="muted">Before a job: look around, list the hazards, decide how you will control each one, and sign. Close it out when the job is done.</p>' +
        '<div class="actions"><a class="btn big" href="#/flha/new" id="new-flha">⚠️ Start FLHA</a></div>' +
        (all.length ? '<div class="card table-wrap"><table><thead><tr><th>Date</th><th>Job</th>' + (admin() ? '<th>Worker</th>' : '') + '<th>Hazards</th><th>Status</th></tr></thead><tbody>' + all.map(function (h) {
          return '<tr><td>' + esc(C.fmtDT(h.done_at)) + '</td><td><a href="#/flha/' + h.id + '"><b>' + esc(h.job) + '</b></a><div class="muted">' + esc(h.location || '') + '</div>' + stamp(h.id, 'hazard_assessments') + '</td>' + (admin() ? '<td>' + esc(name(h.worker_id)) + '</td>' : '') +
            '<td>' + (h.hazards || []).length + '</td><td>' + (h.status === 'closed' ? '<span class="badge b-ok">Closed</span>' : '<span class="badge b-window1">Open</span>') + '</td></tr>';
        }).join('') + '</tbody></table></div>' : '<div class="card muted">No hazard assessments yet.</div>'));
    };
    pages.flhaNew = function () {
      newDraft();
      var eq = C.myEquipToday(), unit = eq && eq.truck_id;
      C.layout('New FLHA', back('#/flha', 'Hazard assessments') + '<h1>Field-level hazard assessment</h1><form data-form="sf-flha"><div class="card"><div class="grid">' +
        field('Job / task *', 'job', '', { required: true, placeholder: 'e.g. Haul frac sand to 12-34 lease' }) + field('Date and time', 'done_at', nowLocal(), { type: 'datetime-local', required: true }) +
        select('Truck / unit', 'unit_id', unitOptions(), unit || '') + '</div>' + locField('') + '</div>' +
        HAZARDS.map(function (g) {
          return '<div class="card"><h2 style="margin-top:0">' + esc(g[0]) + '</h2>' + g[1].map(function (h) {
            return '<div class="hz"><label class="confirm"><input type="checkbox" name="hz" value="' + h[0] + '" data-hz="' + h[0] + '"> ' + esc(h[1]) + '</label><div class="hz-ctl" data-for="' + h[0] + '" hidden>' + field('How will you control it?', 'ctl_' + h[0], '', { placeholder: 'e.g. chains on, slow down, spotter' }) + '</div></div>';
          }).join('') + '</div>';
        }).join('') +
        '<div class="card"><h2 style="margin-top:0">Other hazards</h2>' + [1, 2, 3].map(function (n) { return '<div class="grid">' + field('Hazard', 'ohz_' + n, '') + field('Control', 'octl_' + n, '') + '</div>'; }).join('') + '</div>' +
        '<div class="card"><h2 style="margin-top:0">PPE</h2><div class="check-grid">' + PPE.map(function (p) { return '<label class="check"><input type="checkbox" name="ppe" value="' + esc(p) + '"> ' + esc(p) + '</label>'; }).join('') + '</div>' +
        field('Other controls / notes', 'other_controls', '', { type: 'textarea' }) + '<div class="grid">' + field('Others on this job (crew)', 'crew', '') + field('Working alone? Check-in plan', 'check_in_plan', '', { placeholder: 'e.g. text dispatch every 2 h' }) + '</div></div>' +
        '<div class="card"><h2 style="margin-top:0">Sign</h2>' + field('Your name *', 'signer_name', me().name, { required: true }) + sigHtml('sig-flha') +
        chk('I looked for hazards, I will use these controls, and I will stop and reassess if anything changes.', 'certify', false) +
        '<div class="actions"><button class="big">Save FLHA</button><a class="btn sec" href="#/flha">Cancel</a></div></div></form>');
      initSig('sig-flha');
    };
    forms['sf-flha'] = function (f, d) {
      var errs = [], hz = [], when = new Date(d.done_at);
      formAll(f, 'hz').forEach(function (k) { var h = null; HAZARDS.forEach(function (g) { g[1].forEach(function (x) { if (x[0] === k) h = x; }); }); hz.push({ key: k, label: h ? h[1] : k, control: str(d['ctl_' + k]) }); });
      [1, 2, 3].forEach(function (n) { if (str(d['ohz_' + n])) hz.push({ key: 'other' + n, label: str(d['ohz_' + n]), control: str(d['octl_' + n]) }); });
      if (!str(d.job)) errs.push('Describe the job.');
      if (isNaN(when)) errs.push('Enter the date and time.');
      if (!hz.length) errs.push('Tick at least one hazard (or type one under “Other hazards”).');
      var noCtl = hz.filter(function (h) { return !h.control; }); if (noCtl.length) errs.push('Say how you will control: ' + noCtl.map(function (h) { return h.label; }).join(', '));
      if (!str(d.signer_name)) errs.push('Type your name.');
      if (!signed('sig-flha')) errs.push('Sign in the box.');
      if (!d.certify) errs.push('Tick the statement above the button.');
      if (errs.length) return errBox(f, errs);
      var id = uuid(), path = 'flha/' + me().id + '/' + id + '/signature.png', done = busy(f);
      keepSig(path, 'sig-flha').then(function () {
        return S().save('hazard_assessments', { id: id, worker_id: me().id, done_at: when.toISOString(), job: str(d.job), location: str(d.location), latitude: num(d.latitude), longitude: num(d.longitude), unit_id: d.unit_id || null,
          hazards: hz, ppe: formAll(f, 'ppe'), other_controls: str(d.other_controls), crew: str(d.crew), check_in_plan: str(d.check_in_plan), signer_name: str(d.signer_name), signature_path: path, status: 'open' }, 'insert');
      }).then(function () { C.flash('ok', 'FLHA saved. Close it out when the job is done.' + offlineNote()); C.go('#/flha/' + id); }).catch(function (e) { done(); errBox(f, ['Could not save: ' + C.errText(e)]); });
    };
    pages.flha = function (q, id) {
      var h = get('hazard_assessments', id); if (!h) return C.go('#/flha');
      var mine = h.worker_id === me().id;
      C.layout('FLHA', back('#/flha', 'Hazard assessments') + '<h1>FLHA: ' + esc(h.job) + '</h1><div class="card"><dl class="kv"><dt>Worker</dt><dd>' + esc(name(h.worker_id)) + '</dd><dt>When</dt><dd>' + esc(C.fmtDT(h.done_at)) + '</dd>' +
        (h.location ? '<dt>Where</dt><dd>' + esc(h.location) + '</dd>' : '') + (h.unit_id ? '<dt>Unit</dt><dd>' + esc(C.unitNo(h.unit_id)) + '</dd>' : '') + (h.crew ? '<dt>Crew</dt><dd>' + esc(h.crew) + '</dd>' : '') +
        (h.check_in_plan ? '<dt>Check-in plan</dt><dd>' + esc(h.check_in_plan) + '</dd>' : '') + '<dt>Status</dt><dd>' + (h.status === 'closed' ? '<span class="badge b-ok">Closed ' + esc(C.fmtDT(h.closed_at)) + '</span>' : '<span class="badge b-window1">Open</span>') + stamp(h.id, 'hazard_assessments') + '</dd></dl></div>' +
        '<h2>Hazards and controls</h2><div class="card table-wrap"><table><thead><tr><th>Hazard</th><th>Control</th></tr></thead><tbody>' + (h.hazards || []).map(function (x) { return '<tr><td>' + esc(x.label) + '</td><td>' + esc(x.control || '') + '</td></tr>'; }).join('') + '</tbody></table>' +
        ((h.ppe || []).length ? '<p><b>PPE:</b> ' + h.ppe.map(esc).join(', ') + '</p>' : '') + (h.other_controls ? '<p><b>Other controls:</b> ' + esc(h.other_controls) + '</p>' : '') +
        '<div><b>Signed:</b> ' + esc(h.signer_name || '') + '<div>' + (h.signature_path ? C.photoTag(h.signature_path, 'sig-img') : '') + '</div></div></div>' +
        (h.status === 'closed' ? '<div class="card"><b>Close-out:</b> ' + esc(h.close_note || '') + '</div>' : (mine || admin()) ? '<form class="card" data-form="sf-flha-close" data-id="' + h.id + '"><h2 style="margin-top:0">Close out (job done)</h2>' +
          field('How did it go? *', 'close_note', '', { type: 'textarea', required: true, placeholder: 'e.g. Job complete, hazards stayed controlled, site left clean, no incidents' }) +
          '<div class="actions"><button>Close FLHA</button><a class="btn sec" href="#/incident/new">🚨 Report an incident / near miss</a></div></form>' : '') +
        ((mine || admin()) ? '<div class="actions"><button type="button" class="btn sec danger" data-act="sf-del" data-t="hazard_assessments" data-id="' + h.id + '" data-name="' + esc(h.job || 'FLHA') + '" data-back="#/flha" id="sf-flha-delete">Delete</button></div>' : ''));
    };
    forms['sf-flha-close'] = function (f, d) {
      var h = get('hazard_assessments', f.dataset.id); if (!h) return;
      if (!str(d.close_note)) return errBox(f, ['Write a short close-out note.']);
      S().save('hazard_assessments', Object.assign({}, h, { status: 'closed', closed_at: new Date().toISOString(), close_note: str(d.close_note) })).then(function () { C.flash('ok', 'FLHA closed.' + offlineNote()); C.render(); });
    };

    // =====================================================================
    // Incidents and near misses (report on a phone; admins investigate)
    // =====================================================================
    function incBadge(s) { return '<span class="badge ' + (s === 'closed' ? 'b-ok' : s === 'investigating' ? 'b-window1' : 'b-expired') + '">' + esc(INC_STATUS[s] || s) + '</span>'; }
    pages.incidents = function (q) {
      var A = admin(), st = q.status || '', all = list('incidents').filter(function (i) { return (A || i.reported_by === me().id) && (!st || (st === 'open' ? i.status !== 'closed' : i.status === st)); }).sort(function (a, b) { return String(b.occurred_at).localeCompare(String(a.occurred_at)); });
      var b = function (v, l) { return '<a class="btn sm ' + (st === v ? '' : 'sec') + '" href="#/incidents' + (v ? '?status=' + v : '') + '">' + l + '</a>'; };
      C.layout('Incidents', '<h1>Incidents &amp; near misses</h1><div class="actions"><a class="btn big report-btn" href="#/incident/new" id="new-incident">🚨 Report incident / near miss</a></div>' +
        (st === 'open' ? C.tileWhy(plural(all.length, 'incident') + ' still open (not closed out).', '#/incidents', 'Show all incidents') : '') +
        '<div class="actions">' + b('', 'All') + b('open', 'Open') + b('reported', 'New') + b('investigating', 'Investigating') + b('closed', 'Closed') + (A ? '<button class="btn sm sec" data-act="sf-csv-incidents">⬇ CSV</button>' : '') + '</div>' +
        (all.length ? '<div class="card table-wrap"><table><thead><tr><th>When</th><th>What</th>' + (A ? '<th class="hide-sm">Reported by</th>' : '') + '<th>Status</th></tr></thead><tbody>' + all.map(function (i) {
          return '<tr class="' + (i.status === 'closed' ? '' : 'r-window1') + '" data-incident="' + i.id + '"><td>' + esc(C.fmtDT(i.occurred_at)) + '</td><td><a href="#/incident/' + i.id + '"><b>' + esc(INC_TYPES[i.incident_type] || i.incident_type) + '</b></a>' + (i.injury ? ' <span class="badge b-expired">Injury</span>' : '') +
            '<div class="muted">' + esc(String(i.description || '').slice(0, 90)) + '</div>' + stamp(i.id, 'incidents') + '</td>' + (A ? '<td class="hide-sm">' + esc(name(i.reported_by)) + '</td>' : '') + '<td>' + incBadge(i.status) + '</td></tr>';
        }).join('') + '</tbody></table></div>' : '<div class="card muted">No incidents' + (st ? ' with this status' : '') + '.</div>'));
    };
    acts['sf-csv-incidents'] = function () {
      var rows = list('incidents').sort(function (a, b) { return String(b.occurred_at).localeCompare(String(a.occurred_at)); });
      C.download('incidents-' + today() + '.csv', C.csv(rows, [['Occurred', function (i) { return C.fmtDT(i.occurred_at); }], ['Type', function (i) { return INC_TYPES[i.incident_type]; }], ['Location', function (i) { return i.location; }],
        ['Unit', function (i) { return i.unit_id ? C.unitNo(i.unit_id) : ''; }], ['Reported by', function (i) { return name(i.reported_by); }], ['Injury', function (i) { return i.injury ? 'yes' : 'no'; }], ['Treatment', function (i) { return TREATMENT[i.treatment]; }],
        ['Description', function (i) { return i.description; }], ['Immediate actions', function (i) { return i.immediate_actions; }], ['Status', function (i) { return INC_STATUS[i.status]; }], ['Severity', function (i) { return i.severity; }],
        ['Root cause', function (i) { return i.root_cause; }], ['OHS reportable', function (i) { return i.ohs_reportable ? 'yes' : 'no'; }], ['Corrective actions', function (i) { return actionsFor('incident', i.id).length; }]]), 'text/csv;charset=utf-8');
    };
    pages.incidentNew = function () {
      newDraft();
      var eq = C.myEquipToday();
      C.layout('Report incident', back('#/incidents', 'Incidents') + '<h1>Report an incident or near miss</h1><div class="flash err"><b>Someone hurt or in danger? Call 911 first.</b> Make the scene safe, then fill this in. It works with no service.</div>' +
        '<form data-form="sf-incident"><div class="card"><div class="grid">' + select('What happened? *', 'incident_type', Object.keys(INC_TYPES).map(function (k) { return [k, INC_TYPES[k]]; }), 'near_miss') +
        field('When *', 'occurred_at', nowLocal(), { type: 'datetime-local', required: true }) + select('Unit involved', 'unit_id', unitOptions(), eq && eq.truck_id || '') + '</div>' + locField('') +
        field('Describe what happened *', 'description', '', { type: 'textarea', required: true, placeholder: 'What were you doing, what happened, what was damaged' }) +
        field('What did you do right away?', 'immediate_actions', '', { type: 'textarea', placeholder: 'e.g. stopped, set out triangles, called dispatch, contained the spill' }) + '</div>' +
        '<div class="card"><h2 style="margin-top:0">People</h2><div class="muted">Workers involved:</div>' + workerChecks('worker_ids', [me().id]) + '<div class="grid">' + field('Other people involved', 'other_people', '') + field('Witnesses (names, phone)', 'witnesses', '') + '</div>' +
        chk('Someone was injured', 'injury', false) + '<div class="injury-box" hidden><div class="grid">' + select('Treatment', 'treatment', Object.keys(TREATMENT).map(function (k) { return [k, TREATMENT[k]]; }), 'first_aid') + '</div>' + field('Injury details', 'injury_detail', '', { type: 'textarea', placeholder: 'Who, what body part, what treatment' }) + '</div></div>' +
        '<div class="card"><h2 style="margin-top:0">Photos</h2>' + fileInput('photos', 'photo') + '</div>' +
        '<div class="actions"><button class="big">Submit report</button><a class="btn sec" href="#/">Cancel</a></div><p class="muted">After you submit, the report can’t be changed. Your supervisor will follow up.</p></form>');
    };
    forms['sf-incident'] = function (f, d) {
      var errs = [], when = new Date(d.occurred_at);
      if (!str(d.description)) errs.push('Describe what happened.'); if (isNaN(when)) errs.push('Enter when it happened.');
      if (errs.length) return errBox(f, errs);
      var id = uuid(), done = busy(f), inj = !!d.injury;
      keepFiles('incidents/' + me().id + '/' + id, 'photos').then(function (paths) {
        return S().save('incidents', { id: id, reported_by: me().id, reported_at: new Date().toISOString(), occurred_at: when.toISOString(), incident_type: INC_TYPES[d.incident_type] ? d.incident_type : 'other', location: str(d.location),
          latitude: num(d.latitude), longitude: num(d.longitude), unit_id: d.unit_id || null, worker_ids: formAll(f, 'worker_ids'), other_people: str(d.other_people), description: str(d.description), injury: inj,
          injury_detail: inj ? str(d.injury_detail) : null, treatment: inj && TREATMENT[d.treatment] ? d.treatment : 'none', immediate_actions: str(d.immediate_actions), witnesses: str(d.witnesses), photo_paths: paths, status: 'reported' }, 'insert');
      }).then(function () { C.flash('ok', 'Report submitted. Thank you — reporting near misses prevents injuries.' + offlineNote()); C.go('#/incident/' + id); }).catch(function (e) { done(); errBox(f, ['Could not save: ' + C.errText(e)]); });
    };
    function actionsFor(type, sid) { return list('corrective_actions').filter(function (a) { return a.source_type === type && a.source_id === sid; }); }
    pages.incident = function (q, id) {
      var i = get('incidents', id); if (!i) return C.go('#/incidents');
      var A = admin(), cas = actionsFor('incident', i.id), openCas = cas.filter(function (a) { return a.status !== 'closed'; });
      C.layout('Incident', back('#/incidents', 'Incidents') + '<h1>' + esc(INC_TYPES[i.incident_type] || 'Incident') + ' ' + incBadge(i.status) + '</h1>' +
        '<div class="card"><dl class="kv"><dt>When</dt><dd>' + esc(C.fmtDT(i.occurred_at)) + '</dd><dt>Reported</dt><dd>' + esc(name(i.reported_by)) + ' · ' + esc(C.fmtDT(i.reported_at)) + stamp(i.id, 'incidents') + '</dd>' +
        (i.location ? '<dt>Where</dt><dd>' + esc(i.location) + '</dd>' : '') + (i.unit_id ? '<dt>Unit</dt><dd>' + esc(C.unitNo(i.unit_id)) + '</dd>' : '') +
        ((i.worker_ids || []).length ? '<dt>Workers</dt><dd>' + i.worker_ids.map(name).map(esc).join(', ') + '</dd>' : '') + (i.other_people ? '<dt>Others</dt><dd>' + esc(i.other_people) + '</dd>' : '') + (i.witnesses ? '<dt>Witnesses</dt><dd>' + esc(i.witnesses) + '</dd>' : '') +
        '<dt>Injury</dt><dd>' + (i.injury ? '<b>Yes</b> — ' + esc(TREATMENT[i.treatment] || '') + (i.injury_detail ? ': ' + esc(i.injury_detail) : '') : 'No') + '</dd></dl>' +
        '<h2>What happened</h2><div class="doc-text">' + nl2br(i.description) + '</div>' + (i.immediate_actions ? '<h2>Immediate actions</h2><div class="doc-text">' + nl2br(i.immediate_actions) + '</div>' : '') +
        ((i.photo_paths || []).length ? '<h2>Photos</h2><div>' + i.photo_paths.map(function (p) { return C.photoTag(p); }).join('') + '</div>' : '') + '</div>' +
        (i.status !== 'reported' || A ? '<h2>Investigation</h2>' : '') + (A ? investigationForm(i, openCas) : i.status !== 'reported' ? '<div class="card">' + (i.root_cause ? '<b>Root cause:</b> ' + esc(i.root_cause) : 'Being investigated.') + '</div>' : '') +
        (A ? '<h2>Corrective actions (' + cas.length + ')</h2><div class="card" id="incident-actions">' + actionTable(cas) +
          '<form data-form="sf-action" data-src="incident" data-sid="' + i.id + '" data-back="#/incident/' + i.id + '" class="inline-ca"><b>Add a corrective action</b><div class="grid">' + field('What needs to be done? *', 'title', '', { required: true }) +
          select('Owner', 'owner_id', workerOptions('— choose —'), '') + field('Due date', 'due_date', C.addDays(today(), 14), { type: 'date' }) + select('Priority', 'priority', [['low', 'Low'], ['medium', 'Medium'], ['high', 'High']], 'medium') + '</div><div class="actions"><button class="sm">Add action</button></div></form></div>' : '') + ((A || i.reported_by === me().id) ? '<div class="actions"><button type="button" class="btn sec danger" data-act="sf-del" data-t="incidents" data-id="' + i.id + '" data-name="' + esc((INC_TYPES[i.incident_type] || 'Incident') + (i.location ? ' at ' + i.location : '')) + '" data-back="#/incidents" id="sf-incident-delete">Delete</button></div>' : ''));
    };
    function investigationForm(i, openCas) {
      return '<form class="card" data-form="sf-investigate" data-id="' + i.id + '"><div class="grid">' + select('Status', 'status', Object.keys(INC_STATUS).map(function (k) { return [k, INC_STATUS[k]]; }), i.status) +
        select('Severity', 'severity', [['', '— not set —'], ['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['critical', 'Critical']], i.severity || '') + '</div>' +
        field('Root cause', 'root_cause', i.root_cause, { type: 'textarea', placeholder: 'Why did it really happen? (ask “why?” until you reach something you can fix)' }) +
        field('Contributing factors', 'contributing_factors', i.contributing_factors, { type: 'textarea' }) + field('Investigation notes', 'investigation_notes', i.investigation_notes, { type: 'textarea' }) +
        chk('Reportable to Alberta OHS (serious injury or dangerous occurrence — report right away)', 'ohs_reportable', i.ohs_reportable) + chk('Reported to WCB-Alberta (injury)', 'wcb_reported', i.wcb_reported) +
        '<p class="muted">Closing needs a root cause and every corrective action closed' + (openCas.length ? ' (' + openCas.length + ' still open)' : '') + '.</p><div class="actions"><button>Save investigation</button></div></form>';
    }
    forms['sf-investigate'] = function (f, d) {
      if (!admin()) return; var i = get('incidents', f.dataset.id); if (!i) return;
      var st = INC_STATUS[d.status] ? d.status : i.status, errs = [];
      if (st === 'closed') {
        if (!str(d.root_cause)) errs.push('Enter the root cause before closing.');
        var open = actionsFor('incident', i.id).filter(function (a) { return a.status !== 'closed'; }); if (open.length) errs.push('Close the ' + plural(open.length, 'open corrective action') + ' first.');
      }
      if (errs.length) return errBox(f, errs);
      S().save('incidents', Object.assign({}, i, { status: st, severity: d.severity || null, root_cause: str(d.root_cause), contributing_factors: str(d.contributing_factors), investigation_notes: str(d.investigation_notes),
        ohs_reportable: !!d.ohs_reportable, wcb_reported: !!d.wcb_reported, investigated_by: i.investigated_by || me().id, closed_at: st === 'closed' ? (i.closed_at || new Date().toISOString()) : null, closed_by: st === 'closed' ? me().id : null }))
        .then(function () { C.flash('ok', 'Investigation saved' + (st === 'closed' ? ' — incident closed.' : '.')); C.render(); });
    };

    // =====================================================================
    // Corrective actions
    // =====================================================================
    function srcLink(a) {
      var m = { incident: ['incidents', 'Incident', '#/incident/'], meeting: ['meetings', 'Meeting', '#/meeting/'], hazard: ['hazard_assessments', 'FLHA', '#/flha/'], inspection: ['inspections', 'Inspection', '#/inspection/'] }[a.source_type];
      if (!m || !a.source_id) return esc({ audit: 'Audit', other: 'Other' }[a.source_type] || '');
      return '<a href="' + m[2] + a.source_id + '">' + m[1] + '</a>';
    }
    function caBadge(a) { return '<span class="badge ' + (a.status === 'closed' ? 'b-ok' : overdue(a) ? 'b-expired' : a.status === 'done' ? 'b-window2' : 'b-window1') + '">' + (overdue(a) ? 'Overdue · ' : '') + esc(CA_STATUS[a.status] || a.status) + '</span>'; }
    function actionTable(rows) {
      if (!rows.length) return '<p class="muted">No corrective actions.</p>';
      return '<div class="table-wrap"><table><thead><tr><th>Action</th><th>Owner</th><th>Due</th><th>Status</th></tr></thead><tbody>' + rows.sort(function (a, b) { return (a.status === 'closed') - (b.status === 'closed') || String(a.due_date || '9').localeCompare(String(b.due_date || '9')); }).map(function (a) {
        return '<tr class="' + (overdue(a) ? 'r-expired' : a.status === 'closed' ? '' : 'r-window2') + '" data-action="' + a.id + '"><td><a href="#/action/' + a.id + '"><b>' + esc(a.title) + '</b></a><div class="muted">' + srcLink(a) + '</div>' + stamp(a.id, 'corrective_actions') + '</td><td>' + esc(name(a.owner_id)) + '</td><td class="nw">' + esc(a.due_date || '') + '</td><td>' + caBadge(a) + '</td></tr>';
      }).join('') + '</tbody></table></div>';
    }
    pages.actions = function (q) {
      var A = admin(), st = q.status || 'open', all = list('corrective_actions').filter(function (a) { return (A || a.owner_id === me().id) && (st === 'all' || (st === 'open' ? a.status !== 'closed' : st === 'overdue' ? overdue(a) : a.status === st)); });
      var b = function (v, l) { return '<a class="btn sm ' + (st === v ? '' : 'sec') + '" href="#/actions?status=' + v + '">' + l + '</a>'; };
      C.layout('Corrective actions', '<h1>Corrective actions</h1>' + (q.status === 'open' ? C.tileWhy(plural(all.length, 'corrective action') + ' open' + (all.filter(overdue).length ? ', ' + all.filter(overdue).length + ' overdue' : '') + '.', '#/actions?status=all', 'Show all') : '') + (A ? '<div class="actions"><a class="btn" href="#/action/new" id="new-action">+ New corrective action</a></div>' : '<p class="muted">Actions assigned to you. Mark them done when finished; an admin then signs them off.</p>') +
        '<div class="actions">' + b('open', 'Open') + b('overdue', 'Overdue') + b('done', 'Waiting sign-off') + b('closed', 'Closed') + b('all', 'All') + '</div><div class="card">' + actionTable(all) + '</div>');
    };
    pages.actionNew = function (q) {
      if (!admin()) return C.denied();
      var src = ['incident', 'inspection', 'hazard', 'meeting', 'audit', 'other'].indexOf(q.src) >= 0 ? q.src : 'other';
      C.layout('New corrective action', back('#/actions', 'Corrective actions') + '<h1>New corrective action</h1><form class="card" data-form="sf-action" data-src="' + src + '" data-sid="' + esc(q.sid || '') + '" data-back=""><div class="grid">' +
        field('What needs to be done? *', 'title', '', { required: true }) + select('Owner', 'owner_id', workerOptions('— choose —'), '') + field('Due date', 'due_date', C.addDays(today(), 14), { type: 'date' }) +
        select('Priority', 'priority', [['low', 'Low'], ['medium', 'Medium'], ['high', 'High']], 'medium') + '</div>' + field('Details', 'description', '', { type: 'textarea' }) +
        '<p class="muted">From: ' + esc(src) + (q.sid ? ' (linked)' : '') + '</p><div class="actions"><button>Save</button></div></form>');
    };
    forms['sf-action'] = function (f, d) {
      if (!admin()) return;
      if (!str(d.title)) return errBox(f, ['Say what needs to be done.']);
      if (!d.owner_id) return errBox(f, ['Choose who owns it.']);
      var id = uuid();
      S().save('corrective_actions', { id: id, source_type: f.dataset.src || 'other', source_id: f.dataset.sid || null, title: str(d.title), description: str(d.description), owner_id: d.owner_id, due_date: dt(d.due_date),
        priority: ['low', 'medium', 'high'].indexOf(d.priority) >= 0 ? d.priority : 'medium', status: 'open', created_by: me().id })
        .then(function () { C.flash('ok', 'Corrective action added for ' + name(d.owner_id) + '.' + offlineNote()); C.go(f.dataset.back || '#/action/' + id); });
    };
    pages.action = function (q, id) {
      var a = get('corrective_actions', id); if (!a) return C.go('#/actions');
      var A = admin(), mine = a.owner_id === me().id;
      C.layout('Corrective action', back('#/actions', 'Corrective actions') + '<h1>' + esc(a.title) + ' ' + caBadge(a) + '</h1><div class="card"><dl class="kv"><dt>From</dt><dd>' + srcLink(a) + '</dd><dt>Owner</dt><dd>' + esc(name(a.owner_id)) + '</dd>' +
        '<dt>Due</dt><dd>' + esc(a.due_date || '—') + '</dd><dt>Priority</dt><dd>' + esc(a.priority) + '</dd>' + (a.completion_note ? '<dt>Completion</dt><dd>' + esc(a.completion_note) + (a.completed_at ? ' <span class="muted">' + esc(C.fmtDT(a.completed_at)) + '</span>' : '') + '</dd>' : '') +
        (a.closed_at ? '<dt>Closed</dt><dd>' + esc(C.fmtDT(a.closed_at)) + ' by ' + esc(name(a.closed_by)) + '</dd>' : '') + '</dl>' + (a.description ? '<div class="doc-text">' + nl2br(a.description) + '</div>' : '') + stamp(a.id, 'corrective_actions') + '</div>' +
        ((mine || A) && a.status !== 'closed' ? '<form class="card" data-form="sf-action-update" data-id="' + a.id + '"><h2 style="margin-top:0">Update</h2><div class="grid">' + select('Status', 'status', [['open', 'Open'], ['in_progress', 'In progress'], ['done', 'Done']].concat(A ? [['closed', 'Closed (verified)']] : []), a.status) + '</div>' +
          field('What was done', 'completion_note', a.completion_note, { type: 'textarea' }) + '<div class="actions"><button>Save</button></div></form>' : '') +
        (A && a.status === 'closed' ? '<div class="actions"><button class="btn sec" data-act="sf-ca-reopen" data-id="' + a.id + '">Reopen</button></div>' : '') + (A ? '<div class="actions"><button type="button" class="btn sec danger" data-act="sf-del" data-t="corrective_actions" data-id="' + a.id + '" data-name="' + esc(a.title || 'corrective action') + '" data-back="#/actions" id="sf-action-delete">Delete</button></div>' : ''));
    };
    forms['sf-action-update'] = function (f, d) {
      var a = get('corrective_actions', f.dataset.id); if (!a) return;
      var st = CA_STATUS[d.status] ? d.status : a.status; if (st === 'closed' && !admin()) st = 'done';
      if ((st === 'done' || st === 'closed') && !str(d.completion_note)) return errBox(f, ['Describe what was done.']);
      var o = Object.assign({}, a, { status: st, completion_note: str(d.completion_note), completed_at: st === 'done' || st === 'closed' ? (a.completed_at || new Date().toISOString()) : null });
      if (st === 'closed') { o.closed_at = new Date().toISOString(); o.closed_by = me().id; }
      S().save('corrective_actions', o, admin() ? 'upsert' : 'update').then(function () { C.flash('ok', st === 'closed' ? 'Corrective action closed.' : 'Saved.' + offlineNote()); C.render(); });
    };
    acts['sf-ca-reopen'] = function (el) { var a = get('corrective_actions', el.dataset.id); if (a) S().save('corrective_actions', Object.assign({}, a, { status: 'open', closed_at: null, closed_by: null })).then(function () { C.render(); }); };

    // =====================================================================
    // Training: courses with a short quiz -> completion record (with renewal)
    // =====================================================================
    function courseStatus(c, wid) {
      var l = courseLevel(c, wid), r = courseRecord(c, wid), w = C.windows();
      if (l === 'missing') return c.required && inAudience(c, wid) ? '<span class="badge b-expired">Assigned — not done</span>' : '<span class="badge b-unknown">Not taken</span>';
      return l === 'ok' ? '<span class="badge b-ok">✓ Completed ' + esc(r.completed_on) + (r.expires_on ? ' · renew by ' + esc(r.expires_on) : '') + '</span>' : C.badge(l, w).replace('</span>', ' · renew by ' + esc(r.expires_on) + '</span>');
    }
    pages.training = function (q) {
      var A = admin(), cs = list('courses').filter(function (c) { return c.published || A; }).sort(function (a, b) { return (b.required - a.required) || a.title.localeCompare(b.title); });
      var mineRecs = records(me().id);
      var need = q && q.need === '1'; if (need) { var due = coursesDue(me().id).map(function (c) { return c.id; }); cs = cs.filter(function (c) { return due.indexOf(c.id) >= 0; }); }
      C.layout('Training', '<h1>Training</h1>' + (need ? C.tileWhy(plural(cs.length, 'course') + ' assigned to you that ' + (cs.length === 1 ? 'is' : 'are') + ' not completed, expired or due soon.', '#/training', 'Show all training') : '') + (A ? '<div class="actions"><a class="btn" href="#/course/new" id="new-course">+ New course</a><a class="btn sec" href="#/training/record/new">+ Record outside training</a></div>' : '') +
        (cs.length ? '<div class="doc-list">' + cs.map(function (c) {
          var due = coursesDue(me().id).indexOf(c) >= 0, n = A ? workers().filter(function (w) { return c.required && inAudience(c, w.id); }) : [];
          return '<a class="card doc-row' + (due ? ' needs' : '') + '" href="#/course/' + c.id + '" data-course="' + c.id + '"><div><b>' + esc(c.title) + '</b>' + (c.published ? '' : ' <span class="badge b-window2">Draft</span>') +
            '<div class="muted">' + ((c.questions || []).length ? plural(c.questions.length, 'question') + ' · pass ' + c.pass_mark + '%' : 'Read and complete') + (c.renewal_months ? ' · renew every ' + plural(c.renewal_months, 'month') : '') + (c.required ? ' · required' : '') + '</div></div><div>' + courseStatus(c, me().id) +
            (A && c.required ? ' <span class="badge b-unknown">' + n.filter(function (w) { var l = courseLevel(c, w.id); return l !== 'missing' && l !== 'expired'; }).length + '/' + n.length + ' current</span>' : '') + '</div></a>';
        }).join('') + '</div>' : '<div class="card muted">No courses yet.</div>') +
        '<h2>' + (A ? 'Recent completions' : 'My training records') + '</h2><div class="card table-wrap">' + recTable(A ? list('training_records').sort(function (a, b) { return String(b.completed_on).localeCompare(String(a.completed_on)); }).slice(0, 30) : mineRecs, A) + '</div>');
    };
    function recTable(rs, showWorker) {
      if (!rs.length) return '<p class="muted">None yet.</p>';
      var w = C.windows();
      return '<table><thead><tr>' + (showWorker ? '<th>Worker</th>' : '') + '<th>Training</th><th>Completed</th><th>Renew by</th></tr></thead><tbody>' + rs.map(function (r) {
        var l = r.expires_on ? level(r.expires_on) : 'ok';
        return '<tr class="r-' + l + '" data-record="' + r.id + '">' + (showWorker ? '<td><a href="#/worker/' + r.worker_id + '">' + esc(name(r.worker_id)) + '</a></td>' : '') + '<td>' + esc(r.title) + (r.score != null ? ' <span class="muted">(' + r.score + '%)</span>' : '') + (r.source === 'manual' ? ' <span class="muted">outside training</span>' : '') + stamp(r.id, 'training_records') + signoffBlock(r, true) + ((r.file_paths || []).length ? '<div class="muted">' + fileLinks(r.file_paths) + '</div>' : '') + '</td><td class="nw">' + esc(r.completed_on) + '</td><td class="nw">' + (r.expires_on ? esc(r.expires_on) + ' ' + C.badge(l, w) : '—') + '</td></tr>';
      }).join('') + '</tbody></table>';
    }
    pages.course = function (q, id) {
      var c = get('courses', id); if (!c || (!c.published && !admin())) return C.go('#/training');
      var att = list('course_attempts').filter(function (a) { return a.course_id === c.id && a.worker_id === me().id; }).sort(function (a, b) { return String(b.submitted_at).localeCompare(String(a.submitted_at)); });
      var waiting = att.filter(function (a) { return a.passed == null; }), qs = c.questions || [], A = admin();
      C.layout(c.title, back('#/training', 'Training') + '<h1>' + esc(c.title) + '</h1><p class="muted">' + esc(c.description || '') + '</p><div>' + courseStatus(c, me().id) + '</div>' +
        '<div class="card doc-text">' + nl2br(c.content) + '<div class="actions">' + (c.file_path ? '<a class="btn sec" data-file-link="' + esc(c.file_path) + '">📄 Open course PDF</a>' : '') + (c.link_url ? '<a class="btn sec" href="' + esc(c.link_url) + '" target="_blank" rel="noopener">🔗 Open link</a>' : '') + '</div></div>' +
        (att.length ? '<div class="card" id="attempts"><b>Your attempts</b><ul>' + att.map(function (a) { return '<li>' + esc(C.fmtDT(a.submitted_at)) + ' — ' + (a.passed == null ? '<span class="pending-tag">waiting to be marked (needs service)</span>' : a.passed ? '<span class="badge b-ok">Passed ' + a.score + '%</span>' : '<span class="badge b-expired">Not passed ' + a.score + '% (need ' + c.pass_mark + '%)</span>'); }).join('') + '</li></ul></div>' : '') +
        (waiting.length ? '' : '<form class="card quiz" data-form="sf-quiz" data-id="' + c.id + '" id="quiz"><h2 style="margin-top:0">' + (qs.length ? 'Quiz — pass mark ' + c.pass_mark + '%' : 'Complete this course') + '</h2>' +
          qs.map(function (x, n) { return '<fieldset class="q"><legend>' + (n + 1) + '. ' + esc(x.q) + '</legend>' + (x.options || []).map(function (o, k) { return '<label class="opt"><input type="radio" name="q' + n + '" value="' + k + '"> ' + esc(o) + '</label>'; }).join('') + '</fieldset>'; }).join('') +
          (qs.length ? '' : chk('I have read and understood this course.', 'agree', false)) + '<div class="actions"><button class="big">' + (qs.length ? 'Submit answers' : 'Mark complete') + '</button></div>' +
          (qs.length ? '<p class="muted">Your answers are marked by the server, so you need service to see the result. Offline answers are kept and marked when you reconnect.</p>' : '') + '</form>') +
        (A ? courseAdmin(c) : ''));
    };
    function courseAdmin(c) {
      var ws = workers().filter(function (w) { return c.required ? inAudience(c, w.id) : courseRecord(c, w.id); });
      return '<h2>Completion</h2><div class="card table-wrap"><table><tbody>' + (ws.map(function (w) { return '<tr><td>' + esc(w.name) + '</td><td>' + courseStatus(c, w.id) + '</td></tr>'; }).join('') || '<tr><td class="muted">No one yet.</td></tr>') + '</tbody></table></div>' +
        '<div class="actions"><a class="btn" href="#/course/' + c.id + '/edit">Edit course</a></div>';
    }
    forms['sf-quiz'] = function (f, d) {
      var c = get('courses', f.dataset.id); if (!c) return;
      var qs = c.questions || [], ans = qs.map(function (x, n) { return d['q' + n] == null ? null : +d['q' + n]; });
      if (ans.some(function (a) { return a == null; })) return errBox(f, ['Answer every question (' + ans.filter(function (a) { return a == null; }).length + ' left).']);
      if (!qs.length && !d.agree) return errBox(f, ['Tick the box to confirm.']);
      var done = busy(f, 'Submitting…'), id = uuid();
      S().save('course_attempts', { id: id, course_id: c.id, version: c.version || 1, worker_id: me().id, answers: ans, submitted_at: new Date().toISOString() }, 'insert').then(function () {
        if (!C.online()) { C.flash('ok', 'Answers saved on this device. They are marked when you have service.'); return C.render(); }
        return S().sync().then(function () {
          var a = get('course_attempts', id);
          if (a && a.passed) C.flash('ok', 'Passed with ' + a.score + '%! Your completion record is saved' + (c.renewal_months ? ' (renew in ' + plural(c.renewal_months, 'month') + ').' : '.'));
          else if (a && a.passed === false) C.flash('err', 'Score ' + a.score + '% — you need ' + c.pass_mark + '%. Review the course and try again.');
          else C.flash('ok', 'Answers saved. They are marked when you have service.');
          C.render();
        });
      }).catch(function (e) { done(); errBox(f, ['Could not save: ' + C.errText(e)]); });
    };
    // quiz text format: "Q: question" then options, "* right answer" / "- wrong answer"
    function parseQuiz(text) {
      var qs = [], ans = [], errs = [], cur = null;
      String(text || '').split(/\r?\n/).forEach(function (line) {
        var l = line.trim(); if (!l) return;
        var m;
        if ((m = l.match(/^q\s*[:.)]\s*(.+)$/i))) { cur = { q: m[1].trim(), options: [], right: [] }; qs.push(cur); }
        else if ((m = l.match(/^([*\-])\s*(.+)$/)) && cur) { if (m[1] === '*') cur.right.push(cur.options.length); cur.options.push(m[2].trim()); }
        else errs.push('Not understood: “' + l + '” (start questions with “Q:”, answers with “*” for right or “-” for wrong)');
      });
      qs.forEach(function (x, n) {
        if (x.options.length < 2) errs.push('Question ' + (n + 1) + ' needs at least 2 answers.');
        if (x.right.length !== 1) errs.push('Question ' + (n + 1) + ' needs exactly one right answer marked with *.');
        ans.push(x.right[0]);
      });
      return { questions: qs.map(function (x) { return { q: x.q, options: x.options }; }), answers: ans, errors: errs };
    }
    function quizText(c) {
      var k = get('course_keys', c.id), a = k ? k.answers || [] : [];
      return (c.questions || []).map(function (x, n) { return 'Q: ' + x.q + '\n' + (x.options || []).map(function (o, j) { return (a[n] === j ? '* ' : '- ') + o; }).join('\n'); }).join('\n\n');
    }
    pages.courseForm = function (q, id) {
      if (!admin()) return C.denied();
      var c = id ? get('courses', id) : null; if (id && !c) return C.go('#/training');
      newDraft(); var isNew = !c; c = c || { pass_mark: 80, required: true, published: true, audience: 'all', renewal_months: 12 };
      C.layout(isNew ? 'New course' : 'Edit course', back('#/training', 'Training') + '<h1>' + (isNew ? 'New course' : 'Edit: ' + esc(c.title)) + '</h1><form class="card" data-form="sf-course" data-id="' + (isNew ? '' : c.id) + '"><div class="grid">' +
        field('Title *', 'title', c.title, { required: true }) + field('Pass mark (%)', 'pass_mark', c.pass_mark, { type: 'number', extra: 'min="0" max="100"' }) + field('Renew every (months)', 'renewal_months', c.renewal_months, { type: 'number', extra: 'min="1"', hint: '(blank = never expires)' }) + '</div>' +
        field('Short description', 'description', c.description) + field('Course content', 'content', c.content, { type: 'textarea', extra: 'rows="8"', placeholder: 'The lesson text. You can also attach a PDF or a link (e.g. a video).' }) +
        '<div class="grid">' + field('Link (optional)', 'link_url', c.link_url, { type: 'url' }) + '</div><label>PDF (optional)' + (c.file_path ? ' <span class="hint">current: <a data-file-link="' + esc(c.file_path) + '">open</a></span>' : '') + '</label>' + fileInput('pdf', 'doc', '📄 Choose PDF') +
        field('Quiz', 'quiz', isNew ? '' : quizText(c), { type: 'textarea', extra: 'rows="9"', placeholder: 'Q: What must you do before driving a unit with a major defect?\n* Not drive it until it is repaired\n- Drive slowly\n- Report it next week\n\nQ: Next question…' }) +
        '<p class="muted">Write each question on a line starting with <code>Q:</code>, then the answers — mark the right one with <code>*</code> and wrong ones with <code>-</code>. Leave empty for a read-and-complete course. Workers never see which answer is right; the server marks it.</p>' +
        chk('Required training', 'required', c.required) + audienceFields(c) + chk('Published', 'published', c.published) + (isNew ? '' : chk('New version (people need to complete it again)', 'new_version', false)) +
        '<div class="actions"><button>Save course</button></div></form>' + (isNew ? '' : '<div class="card"><button class="danger" data-act="sf-del" data-t="courses" data-id="' + c.id + '" data-name="' + esc(c.title || 'course') + '" data-back="#/training" id="sf-course-delete">Delete</button></div>'));
    };
    forms['sf-course'] = function (f, d) {
      if (!admin()) return;
      var old = f.dataset.id ? get('courses', f.dataset.id) : null, qz = parseQuiz(d.quiz), errs = qz.errors.slice();
      if (!str(d.title)) errs.unshift('Enter a title.');
      var pm = int(d.pass_mark); if (pm == null || pm < 0 || pm > 100) errs.push('Pass mark must be 0–100.');
      if (errs.length) return errBox(f, errs);
      var id = old ? old.id : uuid(), row = Object.assign({}, old || {}, { id: id, title: str(d.title), description: str(d.description), content: str(d.content), link_url: str(d.link_url), questions: qz.questions, pass_mark: pm,
        renewal_months: int(d.renewal_months) || null, required: !!d.required, published: !!d.published, version: old ? (old.version || 1) + (d.new_version ? 1 : 0) : 1, created_by: old ? old.created_by : me().id }, audienceFrom(f, d));
      var done = busy(f);
      keepFiles('docs/' + id, 'pdf').then(function (p) { if (p.length) row.file_path = p[0]; return S().save('courses', row); })
        .then(function () { var k = get('course_keys', id); return S().save('course_keys', Object.assign({}, k || {}, { id: id, answers: qz.answers })); })
        .then(function () { C.flash('ok', 'Course saved' + (qz.questions.length ? ' with ' + plural(qz.questions.length, 'question') : '') + '.' + offlineNote()); C.go('#/course/' + id); })
        .catch(function (e) { done(); errBox(f, ['Could not save: ' + C.errText(e)]); });
    };
    pages.recordNew = function (q) {
      if (!admin()) return C.denied();
      C.layout('Record training', back('#/training', 'Training') + '<h1>Record outside training</h1><form class="card" data-form="sf-record"><div class="grid">' + select('Worker *', 'worker_id', workerOptions('— choose —'), q.worker || '') +
        select('Course (optional)', 'course_id', [['', '— not one of our courses —']].concat(list('courses').map(function (c) { return [c.id, c.title]; })), '') + field('Training name *', 'title', '', { placeholder: 'e.g. Defensive driving (classroom)' }) +
        field('Completed on *', 'completed_on', today(), { type: 'date', required: true }) + field('Renew by', 'expires_on', '', { type: 'date' }) + '</div>' + field('Notes', 'notes', '', { type: 'textarea' }) + '<div class="actions"><button>Save</button></div></form>');
    };
    forms['sf-record'] = function (f, d) {
      if (!admin()) return;
      var c = d.course_id && get('courses', d.course_id), title = str(d.title) || (c && c.title);
      if (!d.worker_id || !title || !dt(d.completed_on)) return errBox(f, ['Choose the worker, name the training and enter the completion date.']);
      S().save('training_records', { worker_id: d.worker_id, course_id: c ? c.id : null, title: title, completed_on: dt(d.completed_on), expires_on: dt(d.expires_on) || (c && c.renewal_months ? addMonths(dt(d.completed_on), c.renewal_months) : null), source: 'manual', notes: str(d.notes), created_by: me().id })
        .then(function () { C.flash('ok', 'Training recorded for ' + name(d.worker_id) + '.'); C.go('#/worker/' + d.worker_id); });
    };

    // =====================================================================
    // Tickets / certificates
    // =====================================================================
    function otherExpiryNote(ts) {
      var bits = ts.filter(function (t) { var l = ticketLevel(t); return l === 'expired' || l === 'window1'; }).map(function (t) {
        return ticketTypeLabel(t) + (ticketLevel(t) === 'expired' ? ' expired ' + t.expires_on : ' expires ' + t.expires_on);
      });
      return bits.length ? '<p class="muted other-exp" id="other-exp-note">' + esc(bits.join(' · ')) + '</p>' : '';
    }
    function ticketCardCell(t) {
      var paths = (t.photo_paths || []).concat(t.file_paths || []), seen = {}, out = [];
      paths.forEach(function (p) { if (p && !seen[p]) { seen[p] = 1; out.push(p); } });
      var html = fileLinks(out.slice(0, 3));
      var cards = list('wallet_cards').filter(function (c) { return c.ticket_id === t.id && wcSigned(c); });
      if (cards.length) {
        html += cards.map(function (c) {
          return ' <a class="btn sm sec" href="#/wallet-cards/' + c.id + '" data-wc-list="' + esc(c.id) + '">Wallet card</a>';
        }).join('');
      }
      return html || '<span class="muted">—</span>';
    }
    function ticketRows(ts, showWorker, quiet) {
      if (!ts.length) return '<p class="muted">No tickets on file.</p>';
      var w = C.windows();
      return '<div class="table-wrap"><table><thead><tr>' + (showWorker ? '<th>Worker</th>' : '') + '<th>Ticket</th><th>Expires</th><th>Status</th><th class="hide-sm">Card</th></tr></thead><tbody>' + ts.map(function (t) {
        var l = ticketLevel(t);
        var status = quiet
          ? (t.expires_on ? '<span class="muted">' + (l === 'expired' ? 'Expired' : l === 'window1' ? 'Due soon' : 'Current') + '</span>' : '<span class="muted">No expiry</span>')
          : (t.expires_on ? C.badge(l, w) : '<span class="badge b-ok">OK</span>');
        return '<tr class="' + (quiet ? 'r-quiet' : 'r-' + l) + '" data-ticket="' + t.id + '">' + (showWorker ? '<td><a href="#/worker/' + t.worker_id + '">' + esc(name(t.worker_id)) + '</a></td>' : '') + '<td><a href="#/ticket/' + t.id + '"><b>' + esc(ticketTypeLabel(t)) + '</b></a>' +
          '<div class="muted">' + esc([t.issuer, t.ticket_number].filter(Boolean).join(' · ')) + '</div>' + (t.verified ? ' <span class="badge b-ok">verified</span>' : ' <span class="badge b-unknown">not verified</span>') + stamp(t.id, 'tickets') + signoffBlock(t, true) + '</td>' +
          '<td class="nw">' + esc(t.expires_on || 'no expiry') + (t.expires_on ? '<div class="muted">' + C.ago(C.daysBetween(today(), t.expires_on)) + '</div>' : '') + '</td><td>' + status + '</td><td class="hide-sm">' + ticketCardCell(t) + '</td></tr>';
      }).join('') + '</tbody></table></div>';
    }
    function requiredTicketInfo(wid, type) {
      var mine = ticketsOf(wid);
      var cur = mine.filter(function (x) { return sameTicketType(x.ticket_type, type) && ticketLevel(x) !== 'expired'; })[0];
      var held = cur || mine.filter(function (x) { return sameTicketType(x.ticket_type, type); })[0];
      var l = held ? ticketLevel(held) : 'missing';
      var status = !held ? 'Missing' : (l === 'expired' ? 'Expired' : (l === 'window1' ? 'Expiring' : 'Valid'));
      var cls = !held ? 's-missing' : (l === 'expired' ? 's-expired' : (l === 'window1' ? 's-window1' : 's-ok'));
      var href = held
        ? '#/ticket/' + held.id
        : '#/ticket/new?type=' + encodeURIComponent(type) + (admin() ? '&worker=' + wid : '');
      var sub = held && held.expires_on
        ? ((l === 'expired' ? 'Expired ' : 'Expires ') + held.expires_on)
        : (held ? 'No expiry date' : 'None on file');
      return { type: type, held: held, status: status, cls: cls, href: href, sub: sub };
    }
    function requiredTicketTile(wid, type) {
      var i = requiredTicketInfo(wid, type);
      return '<a class="stat ' + i.cls + '" href="' + i.href + '" data-req-type="' + esc(i.type) + '">' +
        ic('award', 'stat-ic') + '<b class="lbl">' + esc(i.status) + '</b>' + esc(ticketTypeShort(i.type)) +
        '<div class="tile-sub">' + esc(i.sub) + '</div></a>';
    }
    function ticketsSections(wid, opts) {
      opts = opts || {};
      var A = admin(), mine = ticketsOf(wid), reqT = requiredTickets();
      var reqHeld = mine.filter(isRequiredHeld), otherHeld = mine.filter(function (t) { return !isRequiredHeld(t); });
      var miss = reqT.filter(function (type) { return !mine.some(function (x) { return sameTicketType(x.ticket_type, type) && ticketLevel(x) !== 'expired'; }); });
      var self = wid === me().id;
      var otherHref = '#/ticket/new?other=1' + (A && !self ? '&worker=' + wid : '');
      var reqBlock = '<h2>Required tickets</h2>' +
        (reqT.length
          ? '<div class="dash-grid" id="required-tickets">' + reqT.filter(function (type) { return !opts.onlyNeed || requiredTicketInfo(wid, type).status !== 'Valid'; }).map(function (type) { return requiredTicketTile(wid, type); }).join('') + '</div>'
          : '<div class="card" id="required-tickets"><p class="muted">The office has not set required tickets yet.</p></div>') +
        (opts.hideAdd ? '' : '<div class="actions"><a class="btn sm" href="#/ticket/new' + (A && !self ? '?worker=' + wid : '') + '" id="new-ticket">+ Add a required ticket</a></div>');
      var otherTitle = self ? 'My other tickets' : 'Other tickets';
      var otherBlock = '<h2 id="other-tickets">' + otherTitle + '</h2>' +
        '<p class="muted">Certificates this person already holds that the company does not require. They do not affect the compliance score.</p>' +
        otherExpiryNote(otherHeld) +
        '<div class="card" id="other-tickets-list">' + ticketRows(otherHeld, false, true) +
        '<div class="actions"><a class="btn sm" href="' + otherHref + '" id="add-other-ticket">+ Add a ticket you already hold</a></div></div>';
      return { miss: miss, html: reqBlock + otherBlock };
    }
    pages.tickets = function (q) {
      var A = admin();
      if (!A || q.mine) {
        var needOnly = q.need === '1', todoList = needOnly ? ticketTodo(me().id) : [];
        var sec = ticketsSections(me().id, { onlyNeed: needOnly });
        return C.layout('My tickets', '<h1>My tickets &amp; certificates</h1>' +
          (needOnly ? C.tileWhy('<b>Needs attention:</b> ' + (todoList.length ? todoList.map(function (x) { return '<a href="' + x.href + '">' + esc(x.label) + '</a>'; }).join(', ') : 'nothing — all your tickets are current') + '.', '#/tickets?mine=1', 'Show all my tickets') : '') +
          (sec.miss.length ? '<div class="flash err">Required and missing / expired: <b>' + sec.miss.map(esc).join(', ') + '</b></div>' : '') +
          sec.html +
          '<p class="muted">Take a photo or attach a PDF of the card. An admin checks it and marks it verified.</p>');
      }
      var lvF = q.level || '', wF = q.worker || '', unverOnly = q.verified === '0', all = list('tickets').filter(function (t) { var l = ticketLevel(t); return (!wF || t.worker_id === wF) && (!unverOnly || !t.verified) && (!lvF || (lvF === 'due' ? l === 'expired' || l === 'window1' || l === 'window2' : l === lvF)); })
        .sort(function (a, b) { return C.RANK[ticketLevel(a)] - C.RANK[ticketLevel(b)] || String(a.expires_on || '9').localeCompare(String(b.expires_on || '9')); });
      var req = requiredTickets();
      var attn = q.attn === '1' ? peopleProblems() : null, wk = C.windows();
      C.layout('Tickets', '<h1>Tickets &amp; certificates</h1>' +
        (attn ? C.tileWhy(plural(attn.length, 'ticket / licence item') + ' expired, missing or due within ' + wk.w1 + ' days.', '#/tickets', 'Show all tickets') +
          '<div class="card table-wrap" id="tickets-attention"><table><thead><tr><th>Worker</th><th>Item</th><th>Status</th></tr></thead><tbody>' + attn.map(function (x) {
            return '<tr class="r-' + x.i.level + '" data-attn="' + x.w.id + '"><td><a href="#/worker/' + x.w.id + '"><b>' + esc(x.w.name) + '</b></a></td><td><a href="' + x.i.href + '">' + esc(x.i.label) + '</a><div class="muted">' + esc(x.i.area) + (x.i.due ? ' · ' + esc(x.i.due) : '') + '</div></td><td>' + C.badge(x.i.level, wk) + '</td></tr>';
          }).join('') + '</tbody></table></div>' : '') +
        (unverOnly ? C.tileWhy(plural(all.length, 'ticket') + ' waiting for an admin to check the original card and mark it verified.', '#/tickets', 'Show all tickets') : '') +
        '<form class="filters card" data-form="sf-ticket-filter">' + select('Worker', 'worker', workerOptions('All workers'), wF) +
        select('Show', 'level', [['', 'All'], ['due', 'Expired or expiring'], ['expired', 'Expired'], ['window1', 'Due soon']], lvF) + '<button class="sm">Filter</button><a class="btn sm" href="#/ticket/new' + (wF ? '?worker=' + wF : '') + '" id="new-ticket">+ Add ticket</a>' +
        '<button type="button" class="btn sm sec" data-act="sf-csv-tickets">⬇ CSV</button></form><div class="card">' + ticketRows(all, true) + '</div>' +
        (adminUI() ? ('<h2>Tickets every worker must hold</h2><div id="required-tickets-form"><div class="dash-grid">' + TICKET_TYPES.filter(function (t) { return t !== 'Other'; }).map(function (t) {
          var on = req.indexOf(t) >= 0;
          return '<button type="button" class="stat ' + (on ? 's-ok req-on' : 's-missing req-off') + '" data-act="sf-toggle-required" data-type="' + esc(t) + '" aria-pressed="' + (on ? 'true' : 'false') + '">' +
            ic('award', 'stat-ic') + '<b class="lbl">' + (on ? 'Required' : 'Off') + '</b>' + esc(ticketTypeShort(t)) +
            '<div class="tile-sub">' + (on ? 'Every worker must hold this' : 'Tap to require') + '</div></button>';
        }).join('') + '</div><p class="muted">Tap a tile to require or stop requiring it. Only an admin can change this list. Missing or expired required tickets lower a worker’s compliance score. Other tickets on a worker’s file do not.</p></div>')
          : '<p class="muted">Only an admin can set which tickets every worker must hold.</p>'));
    };
    forms['sf-ticket-filter'] = function (f, d) { var qs = ['worker', 'level'].filter(function (k) { return d[k]; }).map(function (k) { return k + '=' + encodeURIComponent(d[k]); }).join('&'); C.go('#/tickets' + (qs ? '?' + qs : '')); };
    acts['sf-toggle-required'] = function (btn) {
      if (!admin()) return;
      var typ = canonTicketType(btn.getAttribute('data-type'));
      if (!typ || typ === 'Other' || TICKET_TYPES.indexOf(typ) < 0) return;
      var s = C.DB.settings, cur = requiredTickets().slice(), i = cur.indexOf(typ);
      if (i >= 0) cur.splice(i, 1); else cur.push(typ);
      s.required_tickets = cur;
      C.saveSettings(s, typ + (i >= 0 ? ' is no longer required.' : ' is now required.'));
    };
    acts['sf-csv-tickets'] = function () {
      var rows = list('tickets').sort(function (a, b) { return String(a.expires_on || '9').localeCompare(String(b.expires_on || '9')); });
      C.download('tickets-' + today() + '.csv', C.csv(rows, [['Worker', function (t) { return name(t.worker_id); }], ['Ticket', function (t) { return ticketTypeLabel(t); }], ['Issuer', function (t) { return t.issuer; }],
        ['Number', function (t) { return t.ticket_number; }], ['Issued', function (t) { return t.issued_on; }], ['Expires', function (t) { return t.expires_on; }], ['Status', function (t) { return C.levelLabel(ticketLevel(t), C.windows()); }], ['Verified', function (t) { return t.verified ? 'yes' : 'no'; }]]), 'text/csv;charset=utf-8');
    };

    var ticketOcrChain = Promise.resolve(), ticketOcrSeq = 0;
    var TICKET_OCR_LABEL = { ticket_type: 'Ticket type', title: 'Name of ticket', issuer: 'Issued by', ticket_number: 'Ticket / certificate #', issued_on: 'Issued on', expires_on: 'Expires on' };
    function ticketOcrCtx(form) {
      var wid = form.elements.worker_id && form.elements.worker_id.value;
      var months = {};
      Object.keys(TICKET_MONTHS).forEach(function (k) { months[k] = TICKET_MONTHS[k]; });
      months['WHMIS 2015'] = 36;
      return { types: TICKET_TYPES, aliases: TICKET_TYPE_ALIASES, validityMonths: months, workerName: name(wid), today: new Date() };
    }
    function ticketOcrState() { return DRAFT && DRAFT.ocr; }
    function ticketOcrPaint(form) {
      var box = document.getElementById('sf-ocr'), o = ticketOcrState(); if (!box) return;
      if (!o || !window.FleetOcr) { box.hidden = true; box.innerHTML = ''; return; }
      var last = (DRAFT.files.card || [])[(DRAFT.files.card || []).length - 1];
      var again = last ? '<button type="button" class="btn sm sec" data-act="sf-ocr">Read photo again</button>' : '';
      var h = '';
      if (o.state === 'reading') h = '<b>Reading the photo…</b> ' + (o.progress ? Math.round(o.progress * 100) + '%' : '') + '<div class="muted">The first time, the reader downloads once (about 12 MB). Keep filling in the form meanwhile. Nothing is saved until you press Save ticket.</div>';
      else if (o.state === 'error') h = '<b>Could not read the photo.</b> ' + esc(o.error || '') + '<div class="actions">' + again + '</div>';
      else if (o.state === 'done') {
        var names = Object.keys(o.filled || {}).map(function (k) { return TICKET_OCR_LABEL[k] || k; }).filter(Boolean);
        if (o.pdfUnreadable) {
          h = '<b>This PDF could not be read automatically.</b><div class="muted">The file will still be saved when you tap Save ticket. A photo of the card usually fills the form better.</div><div class="actions">' + again + '</div>';
        } else {
          h = names.length
            ? '<b>Filled from photo, please check.</b><div class="muted">Filled ' + names.length + ' field' + (names.length === 1 ? '' : 's') + ': ' + esc(names.join(', ')) + '. Highlighted below — check each one against the card. Nothing is saved until you press Save ticket.' + (o.kept && o.kept.length ? ' Left alone (you already filled): ' + esc(o.kept.join(', ')) + '.' : '') + '</div>'
            : '<b>Could not pick any details out of that photo.</b><div class="muted">Printed or typed cards read best. Lay the card flat in good light, fill the frame, and try again, or fill the form by hand. Nothing is saved until you press Save ticket.</div>';
          if (o.warnings && o.warnings.length) h += '<div class="muted" style="margin-top:.35rem">' + o.warnings.map(function (w) { return esc(w); }).join(' ') + '</div>';
          h += '<div class="actions">' + (names.length ? '<button type="button" class="btn sm sec" data-act="sf-ocr-undo">Undo autofill</button>' : '') + again + '</div>';
        }
      }
      box.innerHTML = h; box.hidden = !h;
      form = form || document.querySelector('form[data-form=sf-ticket]');
      if (form && o && o.filled) Object.keys(o.filled).forEach(function (k) {
        var el = form.elements[k], lab = el && el.closest && el.closest('label');
        if (lab && !(o.cleared && o.cleared[k])) {
          lab.classList.add(o.filled[k].flag ? 'ocr-check' : 'ocr-filled');
          lab.classList.add('ocr-filled');
          if (o.filled[k].note) lab.setAttribute('data-ocr-note', o.filled[k].note);
        }
      });
    }
    function ticketOcrRun(form, entry, force) {
      if (!window.FleetOcr || !DRAFT || !entry || !form) return;
      var src = (entry.type === 'application/pdf' ? (entry.blob || entry.orig) : (entry.orig || entry.blob)); if (!src) return;
      entry.id = entry.id || (++ticketOcrSeq);
      var d = DRAFT, o = d.ocr = d.ocr || { filled: {}, cleared: {}, old: {} };
      o.state = 'reading'; o.progress = 0; o.error = ''; o.kept = []; o.warnings = []; o.pdfUnreadable = false;
      ticketOcrPaint(form);
      ticketOcrChain = ticketOcrChain.then(function () {
        if (DRAFT !== d) return;
        return window.FleetOcr.scanSafety(src, ticketOcrCtx(form), function (p) {
          o.progress = p; if (DRAFT === d && o.state === 'reading') ticketOcrPaint(form);
        }).then(function (res) {
          if (DRAFT !== d) return;
          ticketOcrApply(form, res, entry, force);
        });
      }).catch(function (er) { if (DRAFT !== d) return; o.state = 'error'; o.error = (er && er.message) || 'Something went wrong.'; ticketOcrPaint(form); });
    }
    function ticketOcrApply(form, res, entry, force) {
      var o = DRAFT.ocr, isNew = !form.dataset.id, otherMode = form.dataset.other === '1';
      o.kept = []; o.warnings = (res && res.warnings) || []; o.pdfUnreadable = !!(res && res.pdfUnreadable);
      if (!res || !res.fields) { o.state = 'done'; ticketOcrPaint(form); return; }
      var fields = res.fields;
      // Other-ticket form keeps type locked; use the detected name in the title instead.
      if (otherMode && fields.ticket_type && fields.ticket_type.value && fields.ticket_type.value !== 'Other' && !fields.title) {
        fields = Object.assign({}, fields, { title: { value: fields.ticket_type.value } });
      }
      // Snapshot originals first. Filling issued_on can suggest expires_on, and we must undo to the empty field, not that hint.
      Object.keys(fields).forEach(function (k) {
        if (k === 'holder_name' || (otherMode && k === 'ticket_type')) return;
        var el = form.elements[k]; if (el && !(k in o.old)) o.old[k] = el.value;
      });
      Object.keys(fields).forEach(function (k) {
        if (k === 'holder_name') return;
        if (otherMode && k === 'ticket_type') return;
        var el = form.elements[k], v = fields[k]; if (!el || !v || v.value == null || v.value === '') return;
        var cur = String(el.value || '');
        var mine = o.filled[k] && o.filled[k].file === entry.id && !(o.cleared[k]);
        var ok = force || (!(DRAFT.touched && DRAFT.touched[k]) && (cur === '' || mine || (isNew && (k === 'ticket_type' || k === 'expires_on') && !o.filled[k] && !o.cleared[k])));
        if (!ok) { if (String(v.value) !== cur && TICKET_OCR_LABEL[k]) o.kept.push(TICKET_OCR_LABEL[k]); return; }
        if (el.tagName === 'SELECT' && ![].some.call(el.options, function (op) { return op.value === String(v.value); })) return;
        el.value = String(v.value);
        if (k === 'expires_on') {
          if (v.flag === 'estimated') el.dataset.suggested = el.value;
          else delete el.dataset.suggested;
        }
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        o.filled[k] = { file: entry.id, flag: v.flag || '', note: v.note || '' }; delete o.cleared[k];
      });
      if (otherMode && fields.ticket_type && fields.ticket_type.value && fields.ticket_type.value !== 'Other') {
        o.warnings = o.warnings.concat(['This looks like a ' + fields.ticket_type.value + ' card. If it is a required ticket, add it from the required tiles instead.']);
      }
      o.state = 'done'; C.setDirty(true); ticketOcrPaint(form);
    }
    function ticketOcrUndo(form) {
      var o = ticketOcrState(); form = form || document.querySelector('form[data-form=sf-ticket]'); if (!o || !form) return;
      Object.keys(o.filled || {}).forEach(function (k) {
        var el = form.elements[k]; if (!el) return;
        if (k in o.old) { el.value = o.old[k]; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); }
        var lab = el.closest('label'); if (lab) { lab.classList.remove('ocr-filled', 'ocr-check'); lab.removeAttribute('data-ocr-note'); }
      });
      o.filled = {}; o.old = {}; o.cleared = {}; o.state = 'done'; o.kept = []; o.warnings = []; ticketOcrPaint(form); C.toast('Autofill undone.');
    }
    acts['sf-ocr'] = function (el) {
      var form = el.closest('form') || document.querySelector('form[data-form=sf-ticket]');
      var last = DRAFT && (DRAFT.files.card || [])[(DRAFT.files.card || []).length - 1];
      if (form && last) ticketOcrRun(form, last, true);
    };
    acts['sf-ocr-undo'] = function (el) { ticketOcrUndo(el.closest('form')); };
    document.addEventListener('input', function (e) {
      var t = e.target; if (!e.isTrusted || !t || !t.name || !t.closest || !t.closest('form[data-form=sf-ticket]') || !DRAFT) return;
      (DRAFT.touched = DRAFT.touched || {})[t.name] = 1;
      var o = DRAFT.ocr, lab = t.closest('label');
      if (o && o.filled && o.filled[t.name]) { o.cleared[t.name] = 1; delete o.filled[t.name]; }
      if (lab) { lab.classList.remove('ocr-filled', 'ocr-check'); lab.removeAttribute('data-ocr-note'); }
    }, true);
    document.addEventListener('change', function (e) {
      var t = e.target; if (!e.isTrusted || !t || !t.name || !t.closest || !t.closest('form[data-form=sf-ticket]') || !DRAFT || t.type === 'file') return;
      if (t.name === 'worker_id' && DRAFT.ocr) ticketOcrPaint(t.form);
      (DRAFT.touched = DRAFT.touched || {})[t.name] = 1;
      var o = DRAFT.ocr, lab = t.closest('label');
      if (o && o.filled && o.filled[t.name]) { o.cleared[t.name] = 1; delete o.filled[t.name]; }
      if (lab) { lab.classList.remove('ocr-filled', 'ocr-check'); lab.removeAttribute('data-ocr-note'); }
    }, true);

    pages.ticketForm = function (q, id) {
      var t = id ? get('tickets', id) : null; if (id && !t) return C.go('#/tickets');
      var A = admin(); if (t && !A && t.worker_id !== me().id) return C.denied();
      newDraft(); var isNew = !t;
      var otherMode = q.other === '1' || (!isNew && t && !isRequiredHeld(t) && t.ticket_type === 'Other');
      var prefType = !otherMode && q.type ? canonTicketType(q.type) : '';
      if (prefType && TICKET_TYPES.indexOf(prefType) < 0) prefType = '';
      t = t || { worker_id: A && q.worker ? q.worker : me().id, ticket_type: otherMode ? 'Other' : (prefType || TICKET_TYPES[0]) };
      var backTo = otherMode ? ((A && t.worker_id !== me().id) ? '#/worker/' + t.worker_id : '#/me') : (A ? '#/tickets' : '#/tickets');
      var backLabel = otherMode ? ((A && t.worker_id !== me().id) ? 'Safety file' : 'My safety file') : 'Tickets';
      var selectedType = canonTicketType(t.ticket_type);
      if (TICKET_TYPES.indexOf(selectedType) < 0) selectedType = t.ticket_type;
      C.layout(isNew ? (otherMode ? 'Add other ticket' : 'Add ticket') : 'Ticket', back(backTo, backLabel) + '<h1>' + (isNew ? (otherMode ? 'Add a ticket you already hold' : 'Add a ticket / certificate') : esc(ticketTypeLabel(t))) + '</h1>' +
        (((t.photo_paths || []).length || (t.file_paths || []).length) ? '<div class="card">' + fileLinks((t.photo_paths || []).concat(t.file_paths || [])) + '</div>' : '') +
        (!isNew && window.FleetWalletUI ? window.FleetWalletUI.ticketHtml(t.id) : '') +
        '<form class="card" data-form="sf-ticket" data-id="' + (isNew ? '' : t.id) + '" data-other="' + (otherMode ? '1' : '') + '"><div class="grid">' + (A ? select('Worker', 'worker_id', workerOptions(), t.worker_id) : '<input type="hidden" name="worker_id" value="' + me().id + '">') +
        (otherMode
          ? '<input type="hidden" name="ticket_type" value="Other">' + field('Name of ticket', 'title', t.title, { required: true, placeholder: 'e.g. First Aid from a previous employer' })
          : (select('Ticket type', 'ticket_type', TICKET_TYPES.map(function (x) { return [x, x]; }), selectedType) + '<div class="other-title"' + (selectedType === 'Other' ? '' : ' hidden') + '>' + field('Name of ticket', 'title', t.title) + '</div>')) +
        field('Issued by', 'issuer', t.issuer, { placeholder: 'e.g. Energy Safety Canada, St John Ambulance' }) + field('Ticket / certificate # (optional)', 'ticket_number', t.ticket_number) + field('Issued on', 'issued_on', t.issued_on, { type: 'date' }) +
        '<label>Expires on <span class="hint exp-hint"></span><input type="date" name="expires_on" value="' + esc(t.expires_on || '') + '"></label></div>' +
        '<label>Photo or PDF of the card</label>' + fileInput('card', 'doc', '📷 Add photo or PDF') + '<div id="sf-ocr" class="ocr-box" aria-live="polite" hidden></div>' + field('Notes', 'notes', t.notes, { type: 'textarea' }) +
        (A ? chk('Verified — I checked the original card / certificate', 'verified', t.verified) : (t.verified ? '<p class="muted">Verified by an admin. Changing it sends it back for checking.</p>' : '')) +
        (t.signoff_path || t.signoff_label ? signoffBlock(t) : '') +
        '<div class="actions"><button>Save ticket</button>' + (!isNew && (A || t.worker_id === me().id) ? '<button type="button" class="btn sec danger" data-act="sf-del" data-t="tickets" data-id="' + t.id + '" data-name="' + esc(ticketTypeLabel(t) || 'ticket') + '" data-back="' + backTo + '" id="sf-ticket-delete">Delete</button>' : '') + '</div></form>');
      if (!isNew && window.FleetWalletUI) window.FleetWalletUI.hydrate();
    };
    forms['sf-ticket'] = function (f, d) {
      var old = f.dataset.id ? get('tickets', f.dataset.id) : null, A = admin(), wid = A ? d.worker_id : me().id, errs = [];
      var typ = canonTicketType(d.ticket_type);
      typ = TICKET_TYPES.indexOf(typ) >= 0 ? typ : 'Other';
      if (!wid) errs.push('Choose the worker.'); if (typ === 'Other' && !str(d.title)) errs.push('Name the ticket.');
      if (d.expires_on && d.issued_on && d.expires_on < d.issued_on) errs.push('The expiry date is before the issue date.');
      if (errs.length) return errBox(f, errs);
      var id = old ? old.id : uuid(), done = busy(f), otherSave = typ === 'Other' || f.dataset.other === '1';
      keepFiles('tickets/' + wid + '/' + id, 'card').then(function (paths) {
        return S().save('tickets', Object.assign({}, old || {}, { id: id, worker_id: wid, ticket_type: typ, title: str(d.title), issuer: str(d.issuer), ticket_number: str(d.ticket_number),
          issued_on: dt(d.issued_on), expires_on: dt(d.expires_on), photo_paths: ((old && old.photo_paths) || []).concat(paths), notes: str(d.notes), verified: A ? !!d.verified : false, verified_by: A && d.verified ? (old && old.verified_by) || me().id : null, created_by: old ? old.created_by : me().id }));
      }).then(function () { C.flash('ok', 'Ticket saved.' + offlineNote()); C.go(otherSave ? (A && wid !== me().id ? '#/worker/' + wid : '#/me') : (A ? '#/worker/' + wid : '#/tickets')); }).catch(function (e) { done(); errBox(f, ['Could not save: ' + C.errText(e)]); });
    };

    // =====================================================================
    // Workers (safety file) and compliance dashboard
    // =====================================================================
    pages.workers = function (q) {
      if (!admin()) return C.denied();
      var ws = workers(), pcts = ws.map(function (w) { return compliance(w.id).pct; }), teamPct = pcts.length ? Math.round(pcts.reduce(function (s, n) { return s + n; }, 0) / pcts.length) : 100;
      var att = q && q.attention === '1', all = ws;
      if (att) ws = ws.filter(function (w) { return ticketGaps(w.id).n > 0; });
      C.layout('Workers', '<h1>Workers</h1>' + (att ? '<div class="flash warn" id="workers-filter">Showing ' + ws.length + ' of ' + all.length + ' workers with missing or expired tickets, pictures or signatures. <a href="#/workers">Show all workers</a></div>' : '') + '<p class="muted">Each worker’s safety file: licence, medical, abstract, tickets, training and sign-offs. Add or approve people under <a href="#/users">Users</a>.</p>' +
        '<div class="card workers-sum" id="workers-summary"><div class="ws-n"><b>' + all.length + '</b> ' + (all.length === 1 ? 'worker' : 'workers') + '</div><div class="ws-bar">' + pctBar(teamPct) + '</div><div class="ws-l">team compliance</div></div>' +
        '<div class="card table-wrap"><table><thead><tr><th>Worker</th><th>Compliance</th><th class="hide-sm">Licence</th><th>Needs attention</th></tr></thead><tbody>' +
        ws.map(function (w) {
          var c = compliance(w.id), r = recordOf(w.id);
          return '<tr data-worker="' + w.id + '"><td><a href="#/worker/' + w.id + '"><b>' + esc(w.name) + '</b></a><div class="muted">' + esc((r && r.position) || w.role) + '</div></td><td>' + pctBar(c.pct) + '</td><td class="hide-sm">' + esc(r && r.licence_class ? 'Class ' + r.licence_class : '—') + (r && r.licence_expiry ? '<div class="muted nw">exp ' + esc(r.licence_expiry) + '</div>' : '') + '</td><td>' +
            (att ? '<div class="muted ws-gaps">' + esc(ticketGaps(w.id).text) + '</div>' : '') + (c.problems.length ? '<span class="badge b-expired">' + c.problems.length + '</span> ' + esc(c.problems.slice(0, 2).map(function (i) { return i.label; }).join('; ')) + (c.problems.length > 2 ? '…' : '') : c.soon.length ? '<span class="badge b-window1">' + c.soon.length + ' expiring soon</span>' : (att ? '' : '<span class="badge b-ok">All good</span>')) + '</td></tr>';
        }).join('') + '</tbody></table></div>');
    };
    pages.worker = function (q, wid) {
      if (!admin() && wid !== me().id) return C.denied();
      var p = profileOf(wid); if (!p) return C.go(admin() ? '#/workers' : '#/');
      var r = recordOf(wid) || {}, c = compliance(wid), A = admin(), w = C.windows();
      var acksDone = list('acknowledgements').filter(function (a) { return a.worker_id === wid && a.kind === 'document'; });
      var tg = A && q && q.focus ? ticketGaps(wid) : null;
      C.layout(p.full_name || p.email, (A ? back('#/workers', 'Workers') : '') + '<h1>' + esc(p.full_name || p.email) + (A ? '' : ' — my safety file') + '</h1>' +
        (tg && tg.n ? '<div class="flash warn" id="worker-gaps"><b>Ticket check:</b> ' + esc(tg.text) + '.' + (tg.noPic.length ? '<br>No picture: ' + tg.noPic.map(function (t) { return '<a href="#/ticket/' + t.id + '">' + esc(ticketTypeShort(t.ticket_type)) + '</a>'; }).join(', ') : '') + (tg.unsigned.length ? '<br>Waiting for the worker to sign: ' + tg.unsigned.map(function (k) { return esc(k.title); }).join(', ') : '') + '</div>' : '') +
        '<div class="card"><div class="comp-head">' + pctBar(c.pct) + ' <span class="muted">' + c.ok + ' of ' + c.total + ' items OK</span></div>' +
        (c.problems.length ? '<ul class="warn-list" id="worker-problems">' + c.problems.map(function (i) { return '<li><a href="' + i.href + '">' + esc(i.label) + '</a> <span class="muted">' + esc(i.area) + '</span></li>'; }).join('') + '</ul>' : '<p>✅ Everything is current.</p>') +
        (c.soon.length ? '<p class="muted">Expiring within ' + w.w1 + ' days: ' + c.soon.map(function (i) { return esc(i.label); }).join('; ') + '</p>' : '') + '</div>' +
        '<h2>Driver details</h2><div class="card"><dl class="kv">' + [['Position', r.position], ['Phone', r.phone], ['Emergency contact', [r.emergency_contact, r.emergency_phone].filter(Boolean).join(' · ')], ['Hire date', r.hire_date],
          ['Licence', [r.licence_class && 'Class ' + r.licence_class, r.licence_province, r.licence_number, r.air_brake ? 'air brake (Q)' : ''].filter(Boolean).join(' · ')]].map(function (x) { return '<dt>' + x[0] + '</dt><dd>' + esc(x[1] || '—') + '</dd>'; }).join('') +
        '<dt>Licence expiry</dt><dd>' + (r.licence_expiry ? esc(r.licence_expiry) + ' ' + C.badge(level(r.licence_expiry), w) : '—') + '</dd><dt>Medical expiry</dt><dd>' + (r.medical_expiry ? esc(r.medical_expiry) + ' ' + C.badge(level(r.medical_expiry), w) : '—') + '</dd>' +
        '<dt>Last abstract</dt><dd>' + esc(r.abstract_date || '—') + '</dd></dl>' + (r.id ? stamp(r.id, 'worker_records') : '') + '<div class="actions"><a class="btn sm" href="#/worker/' + wid + '/edit" id="edit-record">Edit details</a></div></div>' +
        ticketsSections(wid).html +
        '<h2>Training</h2><div class="card">' + recTable(records(wid)) + (A ? '<div class="actions"><a class="btn sm sec" href="#/training/record/new?worker=' + wid + '">+ Record outside training</a></div>' : '') + '</div>' +
        '<h2>Signed documents</h2><div class="card">' + (acksDone.length ? '<ul>' + acksDone.sort(function (a, b) { return String(b.signed_at).localeCompare(String(a.signed_at)); }).map(function (a) { var d = get('documents', a.item_id); return '<li>' + (d ? '<a href="#/doc/' + d.id + '">' + esc(d.title) + '</a>' : 'document') + ' v' + a.version + ' <span class="muted">' + esc(C.fmtDT(a.signed_at)) + '</span></li>'; }).join('') + '</ul>' : '<p class="muted">None yet.</p>') + '</div>' +
        '<p class="muted">' + plural(list('hazard_assessments').filter(function (h) { return h.worker_id === wid; }).length, 'hazard assessment') + ' · ' + plural(list('incidents').filter(function (i) { return i.reported_by === wid; }).length, 'incident report') + ' · ' +
        plural(list('meetings').filter(function (m) { return (m.attendees || []).some(function (a) { return a.worker_id === wid; }); }).length, 'meeting') + ' attended</p>');
    };
    pages.workerEdit = function (q, wid) {
      if (!admin() && wid !== me().id) return C.denied();
      var p = profileOf(wid); if (!p) return C.go('#/');
      var r = recordOf(wid) || { licence_province: 'AB' };
      C.layout('Edit details', back('#/worker/' + wid, 'Safety file') + '<h1>Driver details — ' + esc(p.full_name || p.email) + '</h1><form class="card" data-form="sf-worker" data-id="' + wid + '"><div class="grid">' +
        field('Position', 'position', r.position, { placeholder: 'e.g. Class 1 driver' }) + field('Phone', 'phone', r.phone, { type: 'tel' }) + field('Emergency contact', 'emergency_contact', r.emergency_contact) + field('Emergency phone', 'emergency_phone', r.emergency_phone, { type: 'tel' }) +
        field('Hire date', 'hire_date', r.hire_date, { type: 'date' }) + '</div><h2>Licence</h2><div class="grid">' + select('Licence class', 'licence_class', [['', '—'], ['1', 'Class 1'], ['2', 'Class 2'], ['3', 'Class 3'], ['4', 'Class 4'], ['5', 'Class 5']], r.licence_class || '') +
        select('Province', 'licence_province', C.PROVINCES.map(function (x) { return [x, x]; }), r.licence_province || 'AB') + field('Licence #', 'licence_number', r.licence_number) + field('Licence expiry', 'licence_expiry', r.licence_expiry, { type: 'date' }) +
        field('Medical expiry', 'medical_expiry', r.medical_expiry, { type: 'date' }) + field('Last driver abstract', 'abstract_date', r.abstract_date, { type: 'date', hint: '(reviewed yearly)' }) + '</div>' + chk('Air brake endorsement (Q)', 'air_brake', r.air_brake) +
        field('Notes', 'notes', r.notes, { type: 'textarea' }) + '<div class="actions"><button>Save</button></div></form>');
    };
    forms['sf-worker'] = function (f, d) {
      var wid = f.dataset.id; if (!admin() && wid !== me().id) return;
      var old = recordOf(wid);
      S().save('worker_records', Object.assign({}, old || {}, { id: old ? old.id : wid, worker_id: wid, position: str(d.position), phone: str(d.phone), emergency_contact: str(d.emergency_contact), emergency_phone: str(d.emergency_phone),
        hire_date: dt(d.hire_date), licence_class: str(d.licence_class), licence_province: d.licence_province || 'AB', licence_number: str(d.licence_number), licence_expiry: dt(d.licence_expiry), medical_expiry: dt(d.medical_expiry),
        abstract_date: dt(d.abstract_date), air_brake: !!d.air_brake, notes: str(d.notes) })).then(function () { C.flash('ok', 'Details saved.' + offlineNote()); C.go('#/worker/' + wid); });
    };
    pages.compliance = function (q) {
      if (!admin()) return C.denied();
      var ws = workers(), rows = ws.map(function (w) { return { w: w, c: compliance(w.id) }; }).sort(function (a, b) { return a.c.pct - b.c.pct; });
      var needOnly = q && q.need === '1';
      var avg = rows.length ? Math.round(rows.reduce(function (s, r) { return s + r.c.pct; }, 0) / rows.length) : 100;
      var cas = list('corrective_actions').filter(function (a) { return a.status !== 'closed'; }), od = cas.filter(overdue), exp = peopleExpiries();
      var unsigned = rows.reduce(function (s, r) { return s + r.c.problems.filter(function (i) { return i.area === 'Sign-off'; }).length; }, 0), train = rows.reduce(function (s, r) { return s + r.c.problems.filter(function (i) { return i.area === 'Training'; }).length; }, 0);
      var tix = rows.reduce(function (s, r) { return s + r.c.problems.filter(function (i) { return i.area === 'Ticket' || i.area === 'Licence'; }).length; }, 0);
      var overdueItems = []; rows.forEach(function (r) { r.c.problems.forEach(function (i) { overdueItems.push({ w: r.w, i: i }); }); });
      var allRows = rows; if (needOnly) rows = rows.filter(function (r) { return r.c.pct < 100; });
      C.layout('Compliance', '<h1>Compliance dashboard</h1>' + (needOnly ? C.tileWhy(rows.length + ' of ' + allRows.length + ' workers are below 100% — open a name to see what is missing.', '#/compliance', 'Show all workers') : '') + '<div class="stats"><div class="stat s-comp"><b id="team-pct">' + avg + '%</b>Team compliance</div><div class="stat s-expired"><b>' + rows.filter(function (r) { return r.c.pct < 100; }).length + '</b>Workers not at 100%</div>' +
        '<div class="stat s-window1"><b>' + unsigned + '</b>Missing sign-offs</div><div class="stat s-window2"><b>' + train + '</b>Training due</div><div class="stat s-dnd"><b>' + tix + '</b>Tickets / licences expired or missing</div>' +
        '<a class="stat s-ca" href="#/actions?status=overdue"><b>' + od.length + '</b>Overdue corrective actions (' + cas.length + ' open)</a></div>' +
        '<div class="actions"><button class="btn sm sec" data-act="sf-csv-compliance">⬇ Export CSV</button><button class="btn sm sec" onclick="window.print()">🖨 Print</button></div>' +
        '<h2>By worker</h2><div class="card table-wrap" id="compliance-table"><table><thead><tr><th>Worker</th><th>Score</th><th>Sign-offs</th><th>Training</th><th>Tickets / licence</th></tr></thead><tbody>' + rows.map(function (r) {
          var cnt = function (a) { var all = r.c.items.filter(function (i) { return a.indexOf(i.area) >= 0; }), bad = all.filter(function (i) { return !i.ok; }); return all.length ? (bad.length ? '<span class="badge b-expired">' + bad.length + ' missing</span>' : '<span class="badge b-ok">' + all.length + ' ✓</span>') : '<span class="muted">—</span>'; };
          return '<tr data-worker="' + r.w.id + '"><td><a href="#/worker/' + r.w.id + '"><b>' + esc(r.w.name) + '</b></a></td><td>' + pctBar(r.c.pct) + '</td><td>' + cnt(['Sign-off']) + '</td><td>' + cnt(['Training']) + '</td><td>' + cnt(['Ticket', 'Licence']) + '</td></tr>';
        }).join('') + '</tbody></table></div>' +
        '<h2>Overdue and missing items (' + overdueItems.length + ')</h2><div class="card table-wrap" id="overdue-items">' + (overdueItems.length ? '<table><tbody>' + overdueItems.map(function (x) { return '<tr class="r-expired"><td>' + esc(x.w.name) + '</td><td><a href="' + x.i.href + '">' + esc(x.i.label) + '</a></td><td class="muted">' + esc(x.i.area) + '</td></tr>'; }).join('') + '</tbody></table>' : '<p class="muted">Nothing overdue. 🎉</p>') + '</div>' +
        '<h2 id="people-expiries">Upcoming expiries</h2><div class="card table-wrap">' + (exp.length ? expTable(exp) : '<p class="muted">Nothing expiring in the next ' + C.windows().w2 + ' days.</p>') + '</div>' +
        '<h2>Open corrective actions (' + cas.length + ')</h2><div class="card">' + actionTable(cas) + '</div>' +
        '<h2>Open incidents</h2><div class="card">' + (function () { var oi = list('incidents').filter(function (i) { return i.status !== 'closed'; }); return oi.length ? '<ul>' + oi.map(function (i) { return '<li><a href="#/incident/' + i.id + '">' + esc(INC_TYPES[i.incident_type]) + ' — ' + esc(C.fmtDT(i.occurred_at)) + '</a> ' + incBadge(i.status) + '</li>'; }).join('') + '</ul>' : '<p class="muted">None.</p>'; })() + '</div>');
    };
    acts['sf-csv-compliance'] = function () {
      var rows = workers().map(function (w) { return { w: w, c: compliance(w.id) }; });
      C.download('compliance-' + today() + '.csv', C.csv(rows, [['Worker', function (r) { return r.w.name; }], ['Email', function (r) { return r.w.email; }], ['Compliance %', function (r) { return r.c.pct; }], ['Items OK', function (r) { return r.c.ok; }], ['Items total', function (r) { return r.c.total; }],
        ['Missing / expired', function (r) { return r.c.problems.map(function (i) { return i.label; }).join('; '); }], ['Expiring soon', function (r) { return r.c.soon.map(function (i) { return i.label; }).join('; '); }]]), 'text/csv;charset=utf-8');
    };

    // ---------- routes ----------
    function route(p, q) {
      var m, U = UUIDRE;
      var R = function (re) { return (m = p.match(new RegExp('^' + re + '$'))); };
      if (p === '/library') { pages.library(q); return true; }
      if (p === '/sds') { pages.sds(q); return true; }
      if (p === '/legislation') { pages.legislation(q); return true; }
      if (p === '/legislation/new') { pages.legislationForm(q); return true; }
      if (R('/legislation/' + U + '/edit')) { pages.legislationForm(q, m[1]); return true; }
      if (p === '/doc/new') { pages.docForm(q); return true; }
      if (R('/doc/' + U + '/edit')) { pages.docForm(q, m[1]); return true; }
      if (R('/doc/' + U)) { pages.doc(q, m[1]); return true; }
      if (p === '/bulletins') { pages.bulletins(q); return true; }
      if (p === '/bulletin/new') { pages.bulletinForm(q); return true; }
      if (R('/bulletin/' + U + '/edit')) { pages.bulletinForm(q, m[1]); return true; }
      if (R('/bulletin/' + U)) { pages.bulletin(q, m[1]); return true; }
      if (p === '/meetings') { pages.meetings(q); return true; }
      if (p === '/meeting/new') { pages.meetingNew(q); return true; }
      if (R('/meeting/' + U)) { pages.meeting(q, m[1]); return true; }
      if (p === '/flha') { pages.flhaList(q); return true; }
      if (p === '/flha/new') { pages.flhaNew(q); return true; }
      if (R('/flha/' + U)) { pages.flha(q, m[1]); return true; }
      if (p === '/incidents') { pages.incidents(q); return true; }
      if (p === '/incident/new') { pages.incidentNew(q); return true; }
      if (R('/incident/' + U)) { pages.incident(q, m[1]); return true; }
      if (p === '/actions') { pages.actions(q); return true; }
      if (p === '/action/new') { pages.actionNew(q); return true; }
      if (R('/action/' + U)) { pages.action(q, m[1]); return true; }
      if (p === '/training') { pages.training(q); return true; }
      if (p === '/training/record/new') { pages.recordNew(q); return true; }
      if (p === '/course/new') { pages.courseForm(q); return true; }
      if (R('/course/' + U + '/edit')) { pages.courseForm(q, m[1]); return true; }
      if (R('/course/' + U)) { pages.course(q, m[1]); return true; }
      if (p === '/tickets') { pages.tickets(q); return true; }
      if (p === '/ticket/new') { pages.ticketForm(q); return true; }
      if (R('/ticket/' + U)) { pages.ticketForm(q, m[1]); return true; }
      if (p === '/workers') { pages.workers(q); return true; }
      if (p === '/me') { pages.worker(q, me().id); return true; }
      if (R('/worker/' + U + '/edit')) { pages.workerEdit(q, m[1]); return true; }
      if (R('/worker/' + U)) { pages.worker(q, m[1]); return true; }
      if (p === '/compliance') { pages.compliance(q); return true; }
      return false;
    }

    return {
      route: route, navCounts: navCounts, todoTiles: todoTiles, adminDash: adminDash, dashStats: dashStats, compliance: compliance, ticketGaps: ticketGaps, workerAttention: workerAttention, workersTileHref: workersTileHref, todo: todo, todoHref: todoHref, ticketTodo: ticketTodo, peopleProblems: peopleProblems,
      tableNames: { worker_records: 'Worker details', tickets: 'Ticket', documents: 'Document', bulletins: 'Bulletin', acknowledgements: 'Signature / acknowledgement', meetings: 'Safety meeting',
        hazard_assessments: 'Hazard assessment', incidents: 'Incident report', corrective_actions: 'Corrective action', courses: 'Course', course_keys: 'Quiz answers', course_attempts: 'Quiz answers', training_records: 'Training record', wallet_cards: 'Wallet card' }
    };
  };
})();
