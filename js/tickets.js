/* Fleet Manager — load tickets (field / truck tickets) for vac and tank hauling.
   One row per paper ticket: date, ticket #, truck, trailer, customer, PO / AFE, from (LSD / site), to (facility),
   product, volume (m³), hours, wait hours, chain-ups, notes and a photo of the paper ticket (read on the device by js/ocr.js to pre-fill the form; never saves by itself).
   Drivers see and enter only their own tickets; admins see every unit and driver with monthly totals.
   Admin only: customer rates (per m³, hourly, wait, chain-up, fuel surcharge, other charges), dollar amounts, rates locked onto a ticket when it is approved.
   Drivers receive company rates and dollar amounts only while the office leaves "Can see rates" on for them (Users → Edit); the database empties the driver rate views when it is off, but the driver's own pay still shows. Pay type is % contract (today) or Hourly (hours × wage). Export to Excel (.xlsx) with SheetJS, bundled in js/vendor so it works offline. Plugs into app.js like binder.js. */
(function () {
  'use strict';
  window.FleetTickets = function (C) {
    var esc = C.esc, icon = C.icon, S = function () { return C.S; };
    var PRODUCTS = ['Produced water', 'Fresh water', 'Flowback', 'Crude oil', 'Condensate', 'Emulsion', 'Drilling fluid / mud', 'Sludge', 'Rinse water', 'Brine', 'Other'];
    var DRAFT = null; // photos picked on the ticket form on screen: { id, files: [{blob,url}], keep: [paths] }
    var RMB_FILE = null; // receipt picked on the reimbursement form

    function me() { return C.user; }
    function admin() { return C.adminView ? C.adminView() : C.isAdmin(); }
    function month0() { return C.today().slice(0, 7); }
    function year0() { return C.today().slice(0, 4); }
    function shiftMonth(m, n) { var y = +m.slice(0, 4), mo = +m.slice(5, 7) - 1 + n; y += Math.floor(mo / 12); mo = ((mo % 12) + 12) % 12; return y + '-' + C.pad(mo + 1); }
    function monthLabel(m) { if (m === 'all') return 'All months'; var d = new Date(+m.slice(0, 4), +m.slice(5, 7) - 1, 1); return d.toLocaleDateString('en-CA', { month: 'long', year: 'numeric' }); }
    var MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    function yearsWithTickets() {
      var cur = +year0(), ys = {};
      ys[cur] = 1; ys[cur - 1] = 1; // previous year stays listed after New Year, even before tickets sync
      all().forEach(function (t) { var y = +String(t.ticket_date || '').slice(0, 4); if (y > 2000) ys[y] = 1; });
      return Object.keys(ys).map(Number).sort(function (a, b) { return b - a; });
    }
    function yearOpts() { return yearsWithTickets().map(function (y) { return [String(y), String(y)]; }); }
    function monthOptsInYear(year, withAll) {
      var y = String(year), out = withAll ? [['all', 'All months']] : [];
      for (var i = 1; i <= 12; i++) out.push([y + '-' + C.pad(i), MONTH_NAMES[i - 1]]);
      return out;
    }
    function ticketInYear(t, year) { return String(t && t.ticket_date || '').slice(0, 4) === String(year); }
    function monthSheetName(ym) { var names = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']; return /^\d{4}-\d{2}$/.test(ym || '') ? names[+ym.slice(5, 7) - 1] + ' ' + ym.slice(0, 4) : 'No date'; }
    function n2(v) { return v == null || v === '' ? '' : (Math.round(+v * 100) / 100).toLocaleString('en-CA', { minimumFractionDigits: 0, maximumFractionDigits: 2 }); }
    function r2(v) { return Math.round((+v || 0) * 100) / 100; }
    function money(v) { return '$' + (Math.round((+v || 0) * 100) / 100).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
    var DEFAULT_ID = '00000000-0000-4000-8000-0000000000d1';
    var BASIS = [['both', 'Both — charge each rate that is set'], ['m3', 'Volume only (per m³)'], ['hourly', 'Hourly only (per hour)']];
    var BASIS_SHORT = { both: 'm³ + hourly', m3: 'per m³', hourly: 'hourly' };
    var FSC_TYPES = [['none', 'No fuel surcharge'], ['percent', '% of line-haul and wait (not chain-ups)'], ['hour', '$ per hour'], ['m3', '$ per m³']];
    var FSC_SHORT = { none: 'none', percent: '% of line-haul + wait', hour: '$/hour', m3: '$/m³' };
    var OC_UNITS = [['flat', 'Flat amount'], ['ticket', 'Per ticket'], ['m3', 'Per m³'], ['hour', 'Per hour']];
    var OC_SHORT = { flat: 'flat', ticket: 'per ticket', m3: 'per m³', hour: 'per hour' };
    function normCharges(list) {
      return (list || []).map(function (c) {
        return { name: String(c && c.name || '').trim(), amount: c && c.amount != null && c.amount !== '' ? +c.amount : null, unit: (c && OC_SHORT[c.unit]) ? c.unit : 'flat', auto: !!(c && c.auto) };
      }).filter(function (c) { return c.name && c.amount != null && c.amount >= 0; });
    }
    function chargeAmt(c, t) {
      if (c.unit === 'm3') return r2((+t.volume_m3 || 0) * c.amount);
      if (c.unit === 'hour') return r2((+t.hours || 0) * c.amount);
      return r2(c.amount);
    }
    function fscAmt(r, t, base) {
      if (!r || r.fsc_type === 'none' || r.fsc_type == null || r.fsc_value == null) return 0;
      if (r.fsc_type === 'percent') return r2(base * r.fsc_value / 100); // base = volume $ + hourly $ + wait; never chain-ups
      if (r.fsc_type === 'hour') return r2((+t.hours || 0) * r.fsc_value);
      if (r.fsc_type === 'm3') return r2((+t.volume_m3 || 0) * r.fsc_value);
      return 0;
    }
    function fscLabel(r) {
      if (!r || r.fsc_type === 'none' || r.fsc_value == null) return '';
      return (r.fsc_type === 'percent' ? (r2(r.fsc_value) + '% of line-haul + wait') : (money(r.fsc_value) + ' ' + (FSC_SHORT[r.fsc_type] || ''))) + (r.fsc_effective ? ' from ' + r.fsc_effective : '');
    }
    var CARD_SRC = { customer: 1, lane: 1, default: 1 };
    function pickRates(row, src) {
      return row ? { src: src, basis: row.basis || 'both', rate_m3: row.rate_m3, rate_hour: row.rate_hour, rate_wait: row.rate_wait, chainup_charge: row.chainup_charge,
        fsc_type: row.fsc_type || 'none', fsc_value: row.fsc_value, fsc_effective: row.fsc_effective,
        // v96 fix (Chad, Dec 24: 'you have added 215$ to a bunch of tickets that shouldn't have'). A customer card's other charges
        // marked manual (Auto unticked), like Kelt's 're-direct / re-route $215', are only for tickets the office adds them to.
        // Rates taken from the card / a lane keep only the Auto charges; a ticket's own saved charges (approved, special, imported) stay as saved.
        other_charges: normCharges(row.other_charges).filter(function (c) { return CARD_SRC[src] ? c.auto : true; }),
        confidence: row.confidence || 'known', rate_source: row.source || '', effective_date: row.effective_date || '',
        lane_id: row.lane_id || (row.lane && row.lane.id) || null, lane_from: row.lane_from, lane_to: row.lane_to, lane: row.lane || null } : null;
    }
    var WAIT_ALL = 150; // owner rule: wait is $150/hr for every customer; CSV import keeps this
    function custKey(c) { return String(c || '').trim().toLowerCase(); }
    // Matcher-only: tickets entered under a short name or abbreviation use the
    // matching card (strip Ltd/Inc/ULC/punctuation; known short names).
    // Does not rename stored tickets or cards.
    function rateCustKey(c) {
      var k = String(c || '').toLowerCase()
        .replace(/\([^)]*\)/g, ' ')
        .replace(/[^a-z0-9]+/g, ' ')
        .replace(/\b(ltd|limited|inc|incorporated|ulc|llc|corp|corporation|co)\b/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (k === 'kelt') return 'kelt exploration';
      if (k === 'whitecap') return 'whitecap resources';
      if (k === 'arc') return 'arc resources';
      if (k === 'cnrl') return 'canadian natural resources';
      if (k === 'advantage') return 'advantage energy';
      if (k === 'cenovus') return 'cenovus energy';
      if (k === 'ovintiv') return 'ovintiv canada';
      if (k === 'prairie west') return 'prairie west ventures';
      if (k === 'alta gas') return 'altagas';
      if (k === 'nuvista') return 'nuvista energy';
      if (k === 'brenntag') return 'brenntag canada';
      if (k === 'pivotal') return 'pivotal energy partners';
      return k;
    }
    // Pad LSD segments the same way OCR does (14-29-074-8w6 = 14-29-074-08w6).
    // Partial shorts such as 11-31 or 1-14 match a longer LSD on the shared prefix (11-31 = 11-31-073-08W6).
    // Non-LSD names (facilities) stay literal.
    function locParts(s) {
      var t = String(s || '').trim().toLowerCase().replace(/\s+/g, '');
      if (!t) return null;
      var mer = '', body = t, wm = t.match(/^(.+?)w([1-6])$/);
      if (wm) { body = wm[1].replace(/-+$/, ''); mer = 'w' + wm[2]; }
      var parts = body.split('-').filter(Boolean);
      if (!parts.length || parts.length > 4 || !parts.every(function (p) { return /^\d{1,3}$/.test(p); })) return null;
      var widths = [2, 2, 3, 2];
      var out = parts.map(function (p, i) { return p.padStart(widths[i], '0'); });
      if (mer) out.push(mer);
      return out;
    }
    function locKey(s) {
      var p = locParts(s);
      if (!p) return String(s || '').trim().toLowerCase();
      var mer = p.length && /^w[1-6]$/.test(p[p.length - 1]) ? p.pop() : '';
      return mer ? p.join('-') + mer : p.join('-');
    }
    function locMatch(a, b) {
      function split(p) {
        var mer = p.length && /^w[1-6]$/.test(p[p.length - 1]) ? p[p.length - 1] : '';
        return { mer: mer, num: mer ? p.slice(0, -1) : p.slice() };
      }
      var pa = locParts(a), pb = locParts(b);
      if (!pa || !pb) return locKey(a) === locKey(b);
      var A = split(pa), B = split(pb), n = Math.min(A.num.length, B.num.length), i;
      if (A.mer && B.mer && A.mer !== B.mer) return false;
      if (!n) return false;
      for (i = 0; i < n; i++) if (A.num[i] !== B.num[i]) return false;
      return true;
    }
    // Dated rate history: a customer can have several cards, each with its own "Rates effective date".
    // A load uses the card in effect on its ticket date (latest effective date on or before it; a blank date counts
    // as "from the start"). A load dated before every card uses the earliest card. With one card per customer this
    // is exactly the old behaviour. No date given = the card in effect today.
    function effOf(r) { return String((r && r.effective_date) || '').slice(0, 10); }
    function versionOn(list, day) {
      if (!list || !list.length) return null;
      var d = String(day || C.today()).slice(0, 10), pick = null;
      list.forEach(function (r) { if (effOf(r) <= d && (!pick || effOf(r) > effOf(pick))) pick = r; });
      return pick || list[0];
    }
    function byEff(list) { return list.slice().sort(function (a, b) { return effOf(a) < effOf(b) ? -1 : effOf(a) > effOf(b) ? 1 : 0; }); }
    function customerVersions(name) {
      var key = rateCustKey(name);
      if (!key) return [];
      return byEff(S().list('customer_rates').filter(function (r) { return !r.is_default && !r.deleted && rateCustKey(r.customer) === key; }));
    }
    function customerRow(name, day) { return versionOn(customerVersions(name), day); }
    function defaultRow() { return S().list('customer_rates').filter(function (r) { return r.is_default; })[0] || null; }
    function laneLabel(l) {
      if (!l) return '';
      var a = (l.from_location != null ? l.from_location : l.lane_from) || '', b = (l.to_location != null ? l.to_location : l.lane_to) || '';
      a = String(a).trim(); b = String(b).trim();
      var loc = a && b ? a + ' → ' + b : a ? a + ' → (any)' : b ? '(any) → ' + b : '(any lane)';
      if (l.axles != null && l.axles !== '') loc += ' · ' + l.axles + ' axles';
      return loc;
    }
    function ticketAxles(t) { var n = t && t.axles; return (n == null || n === '') ? null : +n; }
    function axleOptions() {
      var raw = (C.DB.settings && C.DB.settings.axle_options) || [6, 7, 8];
      if (typeof raw === 'string') raw = raw.split(/[,\s]+/);
      var out = [];
      (raw || []).forEach(function (x) { var n = parseInt(x, 10); if (n >= 1 && n <= 20 && out.indexOf(n) < 0) out.push(n); });
      return out.length ? out.sort(function (a, b) { return a - b; }) : [6, 7, 8];
    }
    function comboAxles(truckId, trailerId) {
      function n(id) { var u = id && S().get('units', id); return u && u.axles != null ? +u.axles : 0; }
      var s = n(truckId) + n(trailerId);
      return s > 0 ? s : null;
    }
    function suggestAxles(t) {
      if (t && t.axles != null && t.axles !== '') return +t.axles;
      var c = comboAxles(t && t.unit_id, t && t.trailer_id);
      if (c) return c;
      var uid = (t && t.driver_id) || me().id;
      var last = sortT(all().filter(function (x) { return x.driver_id === uid && x.axles != null && x.axles !== ''; }))[0];
      return last ? +last.axles : null;
    }
    function axleSelect(val, suggested) {
      var opts = [['', '—']], seen = {};
      axleOptions().forEach(function (n) { opts.push([String(n), n + ' axles']); seen[n] = 1; });
      if (val != null && val !== '' && !seen[+val]) opts.push([String(val), val + ' axles']);
      var html = C.select('Axles', 'axles', opts, val == null || val === '' ? '' : String(val));
      if (suggested) html = html.replace('<select', '<select data-axle-suggested="1"');
      return html;
    }
    function axleRows(customer) {
      var key = rateCustKey(customer);
      return S().list('customer_axle_rates').filter(function (r) { return key && rateCustKey(r.customer) === key; })
        .sort(function (a, b) { return (+a.axles) - (+b.axles); });
    }
    function axleRow(customer, ax) {
      if (ax == null) return null;
      return axleRows(customer).filter(function (r) { return +r.axles === +ax; })[0] || null;
    }
    function mergeAxle(card, row, src) {
      var base = card ? pickRates(card, src || 'customer') : { basis: 'both', fsc_type: 'none', other_charges: [], rate_wait: null, chainup_charge: null, confidence: 'known' };
      if (!row) return base;
      base.src = src || 'customer';
      base.basis = row.basis || 'both';
      base.rate_m3 = row.rate_m3;
      base.rate_hour = row.rate_hour;
      if (row.fsc_type) { base.fsc_type = row.fsc_type; base.fsc_value = row.fsc_value; base.fsc_effective = row.fsc_effective; }
      base.axle_row = row;
      base.axles = row.axles;
      base.confidence = row.confidence || base.confidence;
      base.rate_source = row.source || base.rate_source;
      base.effective_date = row.effective_date || base.effective_date;
      return base;
    }
    function laneRows() {
      var raw = S().list('lane_rates') || [];
      if (raw.length) return raw;
      if (!ratesOn()) return [];
      return S().list('driver_line_haul_lanes') || [];
    }
    function lanesFor(customer) {
      var key = rateCustKey(customer);
      return laneRows().filter(function (l) { return !l.deleted && key && rateCustKey(l.customer) === key; })
        .sort(function (a, b) { return laneLabel(a).localeCompare(laneLabel(b), 'en', { numeric: true }); });
    }
    function matchScore(lane, from, to) {
      var lf = String(lane.from_location || '').trim(), lt = String(lane.to_location || '').trim();
      var tf = String(from || '').trim(), tt = String(to || '').trim();
      var fm = !lf ? 'any' : (!tf ? 'no' : (locMatch(lf, tf) ? 'yes' : 'no'));
      var tm = !lt ? 'any' : (!tt ? 'no' : (locMatch(lt, tt) ? 'yes' : 'no'));
      if (fm === 'no' || tm === 'no') return 0;
      if (fm === 'yes' && tm === 'yes') return 3;
      if (fm === 'yes' || tm === 'yes') return 2;
      return 1;
    }
    function laneOnDate(l, t) {
      var day = String((t && t.ticket_date) || C.today()).slice(0, 10);
      var eff = String((l && l.effective_date) || '').slice(0, 10);
      return !eff || !day || eff <= day;
    }
    function matchLane(t) {
      if (!t) return null;
      var ax = ticketAxles(t);
      function bestAmong(pred) {
        var best = null, bestS = 0, bestEff = '', bestAt = '';
        lanesFor(t.customer).forEach(function (l) {
          if (!pred(l)) return;
          if (!laneOnDate(l, t)) return;
          var sc = matchScore(l, t.from_location, t.to_location);
          var eff = String(l.effective_date || ''), at = String(l.created_at || '');
          if (sc > bestS || (sc === bestS && sc && (eff > bestEff || (eff === bestEff && at > bestAt)))) {
            best = l; bestS = sc; bestEff = eff; bestAt = at;
          }
        });
        return bestS ? best : null;
      }
      if (ax != null) {
        var sp = bestAmong(function (l) { return l.axles != null && l.axles !== '' && +l.axles === ax; });
        if (sp) return sp;
      }
      return bestAmong(function (l) { return l.axles == null || l.axles === ''; });
    }
    function mergeLane(card, lane, src) {
      var base = card ? pickRates(card, src || 'lane') : { basis: 'both', fsc_type: 'none', other_charges: [], rate_wait: null, chainup_charge: null, confidence: 'known' };
      if (!lane) return base;
      base.src = src || 'lane';
      base.basis = lane.basis || 'both';
      base.rate_m3 = lane.rate_m3;
      base.rate_hour = lane.rate_hour;
      // Lanes have no FSC of their own: keep the client card's dated FSC.
      base.lane = lane; base.lane_id = lane.id; base.lane_from = lane.from_location || ''; base.lane_to = lane.to_location || '';
      if (lane.axles != null && lane.axles !== '') base.axles = +lane.axles;
      base.confidence = lane.confidence || base.confidence;
      base.rate_source = lane.source || base.rate_source;
      base.effective_date = lane.effective_date || base.effective_date;
      return base;
    }
    function withoutDefaultM3(r) {
      if (!r || r.src !== 'default') return r;
      r.rate_m3 = null;
      if (r.basis === 'm3') r.basis = 'both';
      return r;
    }
    function cardRates(t) {
      var c = customerRow(t && t.customer, t && t.ticket_date); return c ? pickRates(c, 'customer') : withoutDefaultM3(pickRates(defaultRow(), 'default'));
    }
    // live rates: lane+axles > lane any-axles > customer+axles > customer card > Default (hourly / wait / chain-up only; no default per-m³).
    // Wait / chain-up / other stay on the card. A ticket with no lane and no customer (or axle) main rate has no amount.
    function liveRates(t) {
      var own = customerRow(t && t.customer, t && t.ticket_date), card = own || defaultRow(), lane = matchLane(t);
      if (lane) return mergeLane(card, lane, 'lane');
      var ar = axleRow(t && t.customer, ticketAxles(t));
      if (ar) return mergeAxle(card, ar, 'customer');
      if (own) { var pr = pickRates(own, 'customer'); pr.history = customerVersions(t.customer).length > 1; return pr; }
      return withoutDefaultM3(pickRates(defaultRow(), 'default'));
    }
    // charged rates: special override, else approval snapshot, else a lane the office picked, else the live match. Admin only.
    function ratesFor(t) {
      if (!admin()) return null;
      var o = t && t.id ? S().get('load_ticket_rates', t.id) : null;
      if (o && (o.source === 'override' || o.source === 'imported')) return pickRates(o, o.source); // imported = Nordic history (fleet_39): the rate the ticket was billed at
      if (o && o.source === 'approved') {
        var r = pickRates(o, 'approved');
        if (o.lane_id || o.lane_from || o.lane_to) { r.lane_id = o.lane_id; r.lane_from = o.lane_from; r.lane_to = o.lane_to; }
        return r;
      }
      if (o && o.source === 'lane' && o.lane_id) {
        var picked = S().get('lane_rates', o.lane_id), card = customerRow(t.customer, t.ticket_date) || defaultRow();
        return picked ? mergeLane(card, picked, 'lane') : pickRates(o, 'lane');
      }
      return liveRates(t);
    }
    function locHints(customer, side) {
      var key = rateCustKey(customer), seen = {}, out = [];
      function add(v) { v = String(v || '').trim(); if (v && !seen[v.toLowerCase()]) { seen[v.toLowerCase()] = 1; out.push(v); } }
      var lists = S().list('lane_rates').concat(S().list('lane_location_hints'));
      lists.forEach(function (l) {
        if (key && rateCustKey(l.customer) !== key) return;
        if (!key && customer) return;
        add(side === 'from' ? l.from_location : l.to_location);
      });
      all().forEach(function (t) {
        if (key && rateCustKey(t.customer) !== key) return;
        if (!key) add(side === 'from' ? t.from_location : t.to_location);
        else add(side === 'from' ? t.from_location : t.to_location);
      });
      return out.sort(function (a, b) { return a.localeCompare(b, 'en', { numeric: true }); });
    }
    function amounts(t, given) {
      var z = { vol: 0, hr: 0, wait: 0, chain: 0, fsc: 0, other: 0, total: 0, rates: null, charges: [] };
      var r = given !== undefined ? given : ratesFor(t); if (!r) return z;
      // Billing report and Nordic invoice use this same function (FleetNordic.priceTicket).
      if (window.FleetNordic && FleetNordic.priceTicket) {
        z = FleetNordic.priceTicket(t, r);
        z.rates = r;
        return z;
      }
      z.rates = r;
      if (r.basis !== 'hourly' && r.rate_m3 != null) z.vol = r2((+t.volume_m3 || 0) * r.rate_m3);
      if (r.basis !== 'm3' && r.rate_hour != null) z.hr = r2((+t.hours || 0) * r.rate_hour);
      if (r.rate_wait != null) z.wait = r2((+t.wait_hours || 0) * r.rate_wait);
      if (r.chainup_charge != null) z.chain = r2((+t.chain_ups || 0) * r.chainup_charge);
      z.charges = (r.other_charges || []).map(function (c) { return Object.assign({}, c, { dollars: chargeAmt(c, t) }); });
      z.other = r2(z.charges.reduce(function (n, c) { return n + c.dollars; }, 0));
      z.fsc = fscAmt(r, t, z.vol + z.hr + z.wait); // line-haul + wait, the way Nordic billed it; not chain-ups
      if (r.src === 'imported') { // FSC as typed on the Nordic workbook (fleet_39) belongs in the FSC column, not under Other
        var typed = r2(z.charges.reduce(function (n, c) { return n + (/^FSC as submitted/.test(c.name) ? c.dollars : 0); }, 0));
        z.fsc = r2(z.fsc + typed); z.other = r2(z.other - typed);
      }
      z.total = r2(z.vol + z.hr + z.wait + z.chain + z.other + z.fsc);
      return z;
    }
    function rateSrcLabel(r) {
      if (!r) return 'no rate set';
      var lane = r.lane ? laneLabel(r.lane) : ((r.lane_from != null || r.lane_to != null) ? laneLabel({ from_location: r.lane_from, to_location: r.lane_to }) : '');
      if (r.src === 'override') return (r.lane_id || r.lane_from != null || r.lane_to != null) ? 'lane rates' + (lane ? ': ' + lane : '') : 'special rates for this ticket';
      if (r.src === 'imported') return 'Nordic history: rates as submitted';
      if (r.src === 'approved') return 'locked when approved' + (lane ? ' (lane: ' + lane + ')' : '');
      if (r.src === 'lane') return 'lane rates' + (lane ? ': ' + lane : '');
      if (r.axle_row) return 'customer rates · ' + r.axle_row.axles + ' axles';
      if (r.src === 'customer') return 'customer rates' + (r.effective_date && r.history ? ' from ' + r.effective_date : '');
      if (r.src === 'default' && !hasMainRate(r)) return 'no rate set';
      return 'default rates';
    }
    function laneCol(t) {
      var r = ratesFor(t);
      if (!r) return '';
      if (r.lane) return laneLabel(r.lane);
      if (r.lane_from != null || r.lane_to != null) return laneLabel({ from_location: r.lane_from, to_location: r.lane_to });
      return '';
    }

    // a ticket can be approved only when the main charge rate is set (wait / chain-up alone is not enough)
    function hasMainRate(r) {
      if (!r) return false;
      if (r.basis === 'm3') return r.rate_m3 != null;
      if (r.basis === 'hourly') return r.rate_hour != null;
      return r.rate_m3 != null || r.rate_hour != null;
    }
    function canApprove(t) { return hasMainRate(ratesFor(t)); }
    function rateHref(t) {
      var c = (t.customer || '').trim() ? customerRow(t.customer, t.ticket_date) : null;
      if (c) return '#/load-rate/' + c.id;
      if ((t.customer || '').trim()) return '#/load-rate/new?customer=' + encodeURIComponent(t.customer.trim());
      return '#/load-rate/default';
    }
    function skipNote(t) { return { id: t.id, no: t.ticket_number || t.ticket_date, customer: (t.customer || '').trim() || 'no customer', href: rateHref(t) }; }
    var SKIP = null;
    function needRateBanner(t, id) {
      var name = (t.customer || '').trim();
      return '<div class="flash warn" id="' + id + '">This ticket can\'t be approved until a rate is set' + (name ? ' for <b>' + esc(name) + '</b>' : ' (add a default rate, or a customer)') + '. <a href="' + rateHref(t) + '" id="' + id + '-link">Add a rate</a>.</div>';
    }
    function skippedBanner() {
      if (!SKIP || !SKIP.skipped.length) return '';
      var items = SKIP.skipped.map(function (x) { return '<a href="#/load/' + x.id + '">' + esc(x.no) + '</a> (' + esc(x.customer) + ' — <a href="' + x.href + '">add a rate</a>)'; }).join(', ');
      return '<div class="flash warn" id="lt-skipped">' + (SKIP.approved ? esc(SKIP.approved + ' ticket' + (SKIP.approved === 1 ? '' : 's') + ' approved. ') : '') +
        'Skipped ' + SKIP.skipped.length + ' without a rate: ' + items + '.</div>';
    }
    function hm(t) { return t ? String(t).slice(0, 5) : ''; }
    function liveUnits() { return C.DB.units.filter(function (u) { return u.status !== 'sold'; }).sort(function (a, b) { return a.unit_number.localeCompare(b.unit_number, 'en', { numeric: true }); }); }
    function trucks() { return liveUnits().filter(function (u) { return u.type !== 'trailer'; }); }
    function trailers() { return liveUnits().filter(function (u) { return u.type === 'trailer'; }); }
    function unitLabel(id) { return id ? C.unitNo(id) : ''; }
    function driverLabel(id, snapshot) { return C.driverName(id, snapshot) || (id === me().id ? me().name : '(unknown driver)'); }
    // tickets this user may see (the server already limits drivers to their own; this also guards a shared phone)
    function all() { var A = admin(), uid = me().id; return S().list('load_tickets').filter(function (t) { return A || t.driver_id === uid; }); }
    // ---------- units reported separately (fleet_43) ----------
    // A unit with "Report this unit separately" switched on (Edit unit, admin only) is kept out of the admin revenue and ticket totals and
    // shown in its own "<unit> – reported separately" section. A ticket belongs to it when its truck is that unit; a ticket with no truck
    // belongs to it when its driver is that unit's assigned driver. Only the admin reports are split: a driver only ever sees their own
    // loads, rates, pay and statements, exactly as before.
    // ---------- lease operators (fleet_45) ----------
    // A person the admin marked as a lease operator owns units (units.owner_id). A unit a lease operator owns is reported separately
    // like C855 (fleet_43), and the admin's Loads page can show Company only, one lease operator, or Combined (whole company).
    function leaseOp(id) { var p = id ? S().get('profiles', id) : null; return p && p.lease_operator && !p.deleted ? p : null; }
    function leaseOps() { return S().list('profiles').filter(function (p) { return p.lease_operator && !p.deleted; }).sort(function (a, b) { return String(a.full_name || a.email).localeCompare(String(b.full_name || b.email)); }); }
    function opName(id) { var p = leaseOp(id) || S().get('profiles', id) || {}; return p.full_name || p.email || C.driverName(id) || 'Lease operator'; }
    function driverLeaseOp(uid) {
      if (!uid) return null;
      var p = S().get('profiles', uid) || (me() && me().id === uid ? me() : null);
      if (!p || p.deleted || !p.lease_operator_id) return null;
      if (admin() || S().get('profiles', p.lease_operator_id)) return leaseOp(p.lease_operator_id) ? p.lease_operator_id : null;
      return p.lease_operator_id;
    }
    function ownerOp(u) { return u && u.owner_id && leaseOp(u.owner_id) ? u.owner_id : null; }
    function opUnits(id) { return (C.DB.units || []).filter(function (u) { return u.owner_id === id && u.status !== 'sold'; }); }
    function sepUnits() { return (C.DB.units || []).filter(function (u) { return (u.report_separately || ownerOp(u)) && u.status !== 'sold'; }); }
    function sepUnitOf(t) {
      var us = sepUnits(); if (!us.length || !t) return null;
      if (t.unit_id) return us.filter(function (u) { return u.id === t.unit_id; })[0] || null;
      return t.driver_id ? (us.filter(function (u) { return u.driver_id === t.driver_id; })[0] || null) : null;
    }
    function ticketOp(t) { var u = sepUnitOf(t); if (u && ownerOp(u)) return ownerOp(u); return t && t.driver_id ? driverLeaseOp(t.driver_id) : null; }
    function isSepTicket(t) { return !!(t && (sepUnitOf(t) || driverLeaseOp(t.driver_id))); }
    function rvLabel(rv) { return rv === 'all' ? 'Combined (whole company)' : rv ? opName(rv) + ' – lease operator' : 'Company only'; }
    function curRv() { var h = C.parseHash(); return h.path === '/loads' ? readFilter(h.q).rv : ''; }
    function inRv(t, rv) { return !rv || rv === 'all' || ticketOp(t) === rv; }
    function viewingSep(f) { return !!(f && f.unit && sepUnits().some(function (u) { return u.id === f.unit; })); }
    // {main, sep}: admin only, and not while the admin has filtered to the separate unit itself (then the page just shows that unit)
    function splitTickets(list, f) {
      if (!admin() || (!sepUnits().length && !leaseOps().length) || viewingSep(f) || (f && f.rv)) return { main: list, sep: [] }; // Combined / one lease operator: no split
      var o = { main: [], sep: [] };
      list.forEach(function (t) { (isSepTicket(t) ? o.sep : o.main).push(t); });
      return o;
    }
    // grouped under the unit they are reported with, so a ticket with no truck shows under C855 rather than "(no truck)"
    function bySepUnit(list) { return groupBy(list, function (t) { var u = sepUnitOf(t); return u && u.id; }, function (k) { return k ? unitLabel(k) : '(no truck)'; }); }
    function sepNames(list) { var seen = {}, out = []; (list || []).forEach(function (t) { var u = sepUnitOf(t); if (u && !seen[u.id]) { seen[u.id] = 1; out.push(u.unit_number); } }); return out.join(', '); }
    function sepTitle() { var us = sepUnits(); return us.length === 1 ? us[0].unit_number + ' – reported separately' : 'Reported separately (' + us.map(function (u) { return u.unit_number; }).join(', ') + ')'; }
    function sepPill(t, f) {
      if (!admin() || viewingSep(f)) return '';
      var u = sepUnitOf(t);
      if (u) return '<div class="sep-pill"><span class="badge b-sep" title="Left out of the company totals">' + esc(u.unit_number) + ' – separate</span></div>';
      var op = driverLeaseOp(t.driver_id);
      return op ? '<div class="sep-pill"><span class="badge b-sep" title="Left out of the company totals">' + esc(opName(op)) + ' – lease op</span></div>' : '';
    }
    // A ticket on a unit reported separately (C855 / lease op unit) or driven by a hired lease op driver is not paid by Anarchy.
    function unpaidUnit(t, uid) {
      var d = (t && t.driver_id) || uid;
      return !!t && !isHistory(t) && (!!sepUnitOf({ unit_id: t.unit_id, driver_id: d }) || !!driverLeaseOp(d));
    }
    function unpaidInfo(t, uid) {
      var d = (t && t.driver_id) || uid;
      var su = sepUnitOf({ unit_id: t.unit_id, driver_id: d });
      var lop = !su ? driverLeaseOp(d) : null;
      return { matched: false, unpaid: true, unit: su ? su.unit_number : (lop ? (opName(lop) + ' lease op') : ''), lineHaul: null, parts: null, base: null, percent: payPercent(uid), pay: null, truck: null,
        hours: 0, waitHours: 0, paidHours: 0, wage: hourlyWage(uid) };
    }
    function sepBanner(f) {
      if (!admin() || !viewingSep(f) || f.rv) return '';
      var u = sepUnits().filter(function (x) { return x.id === f.unit; })[0];
      return '<div class="card lt-sep-card" id="lt-sep-banner"><b>' + esc(u.unit_number) + ' – reported separately.</b> <span class="muted">These figures are for this unit only and are not part of the company totals.</span></div>';
    }
    function sepCard(f, sp) {
      if (!admin() || !sepUnits().length || viewingSep(f) || f.rv) return '';
      var link = function (k) { return qs(f, { unit: k }); }, first = sepUnits()[0];
      if (!sp.sep.length) return '<div class="card lt-sep-card" id="lt-sep"><div class="card-h"><b>' + esc(sepTitle()) + '</b></div><p class="muted lt-sep-line">No tickets for this filter. Not included in the totals above.</p></div>';
      return totTable(sepTitle(), bySepUnit(sp.sep), 'lt-sep', link, 'Subtotal').replace('class="card table-wrap lt-tot"', 'class="card table-wrap lt-tot lt-sep-card"').replace('</table></div>',
        '</table><p class="muted lt-sep-line">Not included in the tickets, m³, hours or Billed figures above. <a href="' + link(first.id) + '" id="lt-sep-open">Show these tickets</a></p></div>');
    }
    function sortT(l) { return l.sort(function (a, b) { return String(b.ticket_date).localeCompare(String(a.ticket_date)) || String(b.created_at || b.updated_at).localeCompare(String(a.created_at || a.updated_at)); }); }
    function pending(t) { return !!S().outbox['load_tickets:' + t.id] || S().pendingFiles().some(function (p) { return (t.photo_paths || []).indexOf(p) >= 0; }); }
    function syncTag(t) { return pending(t) ? '<span class="pending-tag">waiting to upload</span>' : ''; }
    function isHistory(t) { return !!t && t.source === 'nordic_import'; } // imported Nordic history (fleet_39): approved, locked, never priced with today's rates or pay %
    function statusPill(t) { return isHistory(t) ? '<span class="badge b-ok lt-hist-pill">Imported · verified</span>' : (t.status === 'approved' ? '<span class="badge b-ok">Approved</span>' : '<span class="badge b-window2">Submitted</span>'); }

    // ---------- filtering + totals ----------
    function readFilter(q) {
      q = q || {};
      var view = q.view === 'month' ? 'month' : 'all';
      var year = /^\d{4}$/.test(q.year || '') ? String(q.year) : year0();
      var m;
      if (/^\d{4}-\d{2}$/.test(q.month || '')) { m = q.month; year = m.slice(0, 4); }
      else if (view === 'month') m = q.month === 'all' ? 'all' : month0();
      else m = (q.month === 'all' || !q.month) ? 'all' : 'all';
      if (m !== 'all' && m.slice(0, 4) !== year) m = year + m.slice(4);
      return { view: view, year: year, month: m, unit: q.unit || '', driver: admin() ? q.driver || '' : '', customer: q.customer || '', status: q.status === 'submitted' || q.status === 'approved' ? q.status : '', q: String(q.q || '').trim(),
        rv: admin() ? (q.rv === 'all' ? 'all' : (q.rv && leaseOp(q.rv) ? q.rv : '')) : '' };
    }
    // a ticket's driver: its driver_id, or (imported history with no account, e.g. "Derek") name:<driver_name>
    function driverKey(t) { var nm = String(t.driver_name || '').trim(); return t.driver_id || (nm ? 'name:' + nm : ''); }
    function applyFilter(f) {
      return sortT(all().filter(function (t) {
        if (f.month !== 'all' && String(t.ticket_date).slice(0, 7) !== f.month) return false;
        if (f.month === 'all' && f.year && !ticketInYear(t, f.year)) return false;
        if (f.unit && t.unit_id !== f.unit && t.trailer_id !== f.unit && !(!t.unit_id && sepUnitOf(t) && sepUnitOf(t).id === f.unit)) return false;
        if (f.driver && driverKey(t) !== f.driver) return false;
        if (f.rv && !inRv(t, f.rv)) return false;
        if (f.customer && (t.customer || '').toLowerCase() !== f.customer.toLowerCase()) return false;
        if (f.status && t.status !== f.status) return false;
        if (f.q) {
          var n = f.q.toLowerCase();
          if (((t.customer || '') + ' ' + (t.ticket_number || '')).toLowerCase().indexOf(n) < 0) return false;
        }
        return true;
      }));
    }
    function sum(list) {
      var A = admin();
      return list.reduce(function (s, t) {
        s.n++; s.m3 += +t.volume_m3 || 0; s.hours += +t.hours || 0; s.wait += +t.wait_hours || 0; s.chain += +t.chain_ups || 0;
        if (A) { var a = amounts(t); if (hasMainRate(a.rates)) { s.av += a.vol; s.ah += a.hr; s.aw += a.wait; s.ac += a.chain; s.af += a.fsc; s.ao += a.other; s.ab += r2((a.vol || 0) + (a.hr || 0) + (a.wait || 0)); s.amt += a.total; } }
        return s;
      }, { n: 0, m3: 0, hours: 0, wait: 0, chain: 0, av: 0, ah: 0, aw: 0, ac: 0, af: 0, ao: 0, ab: 0, amt: 0 });
    }
    var BROKERAGE_PCT = 0.16; // Nordic brokerage: 16% of line-haul + wait + other + FSC. Chain-ups stay out.
    function brokerageFor(list) {
      var base = 0;
      (list || []).forEach(function (t) {
        var a = amounts(t);
        if (!hasMainRate(a.rates)) return;
        base = r2(base + (a.vol || 0) + (a.hr || 0) + (a.wait || 0) + (a.other || 0) + (a.fsc || 0));
      });
      return { base: r2(base), amt: r2(base * BROKERAGE_PCT), pct: BROKERAGE_PCT };
    }
    function groupBy(list, key, label) {
      var g = {};
      list.forEach(function (t) { var k = key(t) || ''; (g[k] = g[k] || []).push(t); });
      return Object.keys(g).map(function (k) { var s = sum(g[k]); s.key = k; s.label = label(k); return s; })
        .sort(function (a, b) { return String(a.label).localeCompare(String(b.label), 'en', { numeric: true }); });
    }
    function byUnit(list) { return groupBy(list, function (t) { return t.unit_id; }, function (k) { return k ? unitLabel(k) : '(no truck)'; }); }
    function byDriver(list) { return groupBy(list, function (t) { return t.driver_id || ('name:' + (t.driver_name || '')); }, function (k) { var t = list.filter(function (x) { return (x.driver_id || ('name:' + (x.driver_name || ''))) === k; })[0]; return t ? driverLabel(t.driver_id, t.driver_name) : k; }); }
    function byCustomer(list) { return groupBy(list, function (t) { return (t.customer || '').trim(); }, function (k) { return k || '(no customer)'; }); }
    function byMonth(list) { return groupBy(list, function (t) { return String(t.ticket_date).slice(0, 7); }, function (k) { return monthSheetName(k); }); }
    function byLane(list) { return groupBy(list, function (t) { return laneCol(t) || '(customer card)'; }, function (k) { return k; }); }
    function byAxles(list) { return groupBy(list, function (t) { return ticketAxles(t) != null ? String(ticketAxles(t)) : ''; }, function (k) { return k ? k + ' axles' : '(no axles)'; }); }
    function distinct(field) {
      var seen = {}, out = [];
      sortT(all()).forEach(function (t) { var v = (t[field] || '').trim(); if (v && !seen[v.toLowerCase()]) { seen[v.toLowerCase()] = 1; out.push(v); } });
      return out.sort(function (a, b) { return a.localeCompare(b); });
    }
    function datalist(id, values) { return '<datalist id="' + id + '">' + values.map(function (v) { return '<option value="' + esc(v) + '">'; }).join('') + '</datalist>'; }
    function qs(f, over) {
      var o = Object.assign({}, f, over || {});
      var s = ['year', 'month', 'unit', 'driver', 'customer', 'status', 'q', 'view', 'rv'].filter(function (k) {
        if (k === 'view' && (!o.view || o.view === 'all')) return false;
        if (k === 'year' && o.month && o.month !== 'all' && String(o.month).slice(0, 4) === String(o.year || '')) return false;
        if (k === 'year' && (!o.year || String(o.year) === year0()) && (!o.month || o.month === 'all') && String(o.year || year0()) === year0()) return false;
        return !!o[k];
      }).map(function (k) { return k + '=' + encodeURIComponent(o[k]); }).join('&');
      return '#/loads' + (s ? '?' + s : '');
    }
    function listReturn(t) {
      var h = C.parentHash && C.parentHash('#/load/' + ((t && t.id) || 'new'));
      return (h && String(h).indexOf('#/loads') === 0) ? h : '#/loads';
    }
    function qtyText(t) {
      var bits = [];
      if (+t.volume_m3) bits.push(n2(t.volume_m3) + ' m³');
      if (+t.hours) bits.push(n2(t.hours) + ' h');
      return bits.join(' · ') || '—';
    }
    function viewTabs(f) {
      var allH = qs(Object.assign({}, f, { view: 'all' })), monH = qs(Object.assign({}, f, { view: 'month', month: f.month === 'all' ? (String(f.year) === year0() ? month0() : f.year + '-12') : f.month }));
      return '<div class="lt-views" id="lt-views" role="tablist"><a class="btn sm' + (f.view === 'all' ? '' : ' sec') + '" href="' + allH + '" id="lt-view-all" role="tab" aria-selected="' + (f.view === 'all' ? 'true' : 'false') + '">Overview</a>' +
        '<a class="btn sm' + (f.view === 'month' ? '' : ' sec') + '" href="' + monH + '" id="lt-view-month" role="tab" aria-selected="' + (f.view === 'month' ? 'true' : 'false') + '">By month / unit</a></div>';
    }
    // admin: which revenue stream the page, its tiles, totals, Excel / CSV, print and the Billing report show
    function rvSwitch(f) {
      if (!admin()) return '';
      var ops = leaseOps(); if (!ops.length && !sepUnits().length) return '';
      var b = function (rv, text, id) { return '<a class="btn sm' + ((f.rv || '') === rv ? '' : ' sec') + '" href="' + qs(f, { rv: rv }) + '" id="' + id + '" role="tab" aria-selected="' + ((f.rv || '') === rv ? 'true' : 'false') + '">' + esc(text) + '</a>'; };
      var why = f.rv === 'all' ? 'Every unit together, the company and each lease operator. For analytics only: the Nordic invoice never includes lease-operator units.'
        : f.rv ? 'Only the loads on units ' + esc(opName(f.rv)) + ' owns (' + esc(opUnits(f.rv).map(function (u) { return u.unit_number; }).join(', ') || 'none') + '). Not paid by Anarchy, not on the Nordic invoice.'
        : 'Anarchy\'s own units. Lease-operator units are listed on their own below and left out of these totals.';
      return '<div class="card lt-rv" id="lt-rv"><div class="lt-views" role="tablist"><span class="muted lt-rv-lab">Report:</span>' + b('', 'Company only', 'lt-rv-company') +
        ops.map(function (p) { return b(p.id, (p.full_name || p.email) + ' (lease op)', 'lt-rv-' + p.id); }).join('') + b('all', 'Combined (whole company)', 'lt-rv-all') + '</div>' +
        '<p class="muted lt-rv-why" id="lt-rv-why">' + why + '</p></div>' +
        '<div class="print-only lt-print-head" id="lt-print-head"><b>' + esc(C.DB.settings.company_name || '') + ' · Load tickets · ' + esc(rvLabel(f.rv)) + '</b> · ' + esc(f.month === 'all' ? ('All months of ' + f.year) : monthLabel(f.month)) + '</div>';
    }
    function totNote(r) {
      var bits = [];
      if (r.ac) bits.push('chain-ups ' + money(r.ac));
      if (r.ao) bits.push('other ' + money(r.ao));
      return bits.length ? 'Includes ' + bits.join(', ') + ' in Total' : '';
    }
    function totNoteRow(r, cols) {
      var note = totNote(r);
      return note ? '<tr class="lt-tot-note-row"><td colspan="' + cols + '"><div class="muted lt-tot-note">' + note + '</div></td></tr>' : '';
    }
    function totTable(title, rows, id, link, footLabel) {
      var A = admin(), t = sum([]), cols = A ? 7 : 4; rows.forEach(function (r) { ['n', 'm3', 'hours', 'wait', 'chain', 'af', 'ao', 'ac', 'ab', 'amt'].forEach(function (k) { t[k] = r2((t[k] || 0) + (r[k] || 0)); }); });
      t.n = rows.reduce(function (n, r) { return n + (r.n || 0); }, 0);
      var cells = function (r, th) {
        var c = th ? 'th' : 'td';
        var cell = function (label, value) { return '<' + c + ' class="num"' + (A ? ' data-label="' + label + '"' : '') + '>' + value + '</' + c + '>'; };
        return cell('Tickets', r.n) + cell('Hours', n2(r.hours)) + cell('m³', n2(r.m3)) +
          (A ? cell('Billed', money(r.ab)) + cell('FSC', money(r.af)) + cell('Total', money(r.amt)) : '');
      };
      var heads = '<th>Name</th><th class="num">Tickets</th><th class="num">Hours</th><th class="num">m³</th>' + (A ? '<th class="num">Billed</th><th class="num">FSC</th><th class="num">Total</th>' : '');
      var colsHtml = A
        ? '<colgroup><col class="lt-c-name"><col class="lt-c-qty"><col class="lt-c-qty"><col class="lt-c-qty"><col class="lt-c-money"><col class="lt-c-fsc"><col class="lt-c-money"></colgroup>'
        : '<colgroup><col class="lt-c-name"><col class="lt-c-qty"><col class="lt-c-qty"><col class="lt-c-qty"></colgroup>';
      return '<div class="card table-wrap lt-tot' + (A ? ' lt-tot-admin' : '') + '" id="' + id + '"><div class="card-h"><b>' + esc(title) + '</b></div><table class="tbl">' + colsHtml + '<thead><tr>' + heads + '</tr></thead><tbody>' +
        (rows.length ? rows.map(function (r) { return '<tr class="lt-tot-row"><td>' + (link && r.key ? '<a href="' + link(r.key) + '">' + esc(r.label) + '</a>' : esc(r.label)) + '</td>' + cells(r) + '</tr>' + (A ? totNoteRow(r, cols) : ''); }).join('') : '<tr><td colspan="' + cols + '" class="muted">No tickets.</td></tr>') +
        '</tbody>' + (rows.length ? '<tfoot><tr class="lt-tot-row"><th>' + (footLabel || 'Total') + '</th>' + cells(t, true) + '</tr>' + (A ? totNoteRow(t, cols) : '') + '</tfoot>' : '') + '</table></div>';
    }

    // SAMPLE v83 (Chad, Dec 20): a driver's own pay for the whole current calendar year, for the "Earned this year" tile on their Loads page.
    // Same per-ticket pay as My pay (payFor): line haul + wait + chain-ups x the driver's %, or paid hours x wage for hourly employees.
    // payFor never includes FSC. Units not paid by Anarchy and tickets with no rate give no pay and are left out.
    // Chad, Dec 20 "incorporate all pay for the year": imported Nordic history (Jan-Oct) is included too. Its saved amounts are
    // admin-only, so the server works out the driver's own pay for those tickets (fleet_58, view driver_ticket_pay: own pay only,
    // no rates, no amounts, no FSC). An imported ticket the server could not price counts as "not priced yet".
    function importedOwnPay(t) {
      var row = t && t.id ? (S().list('driver_ticket_pay') || []).filter(function (r) { return r && r.id === t.id; })[0] : null;
      return row && row.matched && row.driver_pay != null && row.driver_pay !== '' ? +row.driver_pay : null;
    }
    function earnedYear(uid, year, month) {
      year = String(year || year0()); month = month || 'all';
      var pay = 0, counted = 0, history = 0, norate = 0, unpaid = 0, pending = 0;
      S().list('load_tickets').forEach(function (t) {
        if (t.deleted || t.driver_id !== uid || String(t.ticket_date).slice(0, 4) !== year) return;
        if (month !== 'all' && String(t.ticket_date).slice(0, 7) !== month) return;
        var info = payFor(t, uid);
        if (info.history) {
          if (isSepTicket(t)) { unpaid++; return; }
          var hp = importedOwnPay(t);
          if (hp == null) { history++; norate++; return; }
          history++; counted++; pay += hp; return;
        }
        if (info.unpaid) { unpaid++; return; }
        if (info.pending) { pending++; norate++; return; }
        if (info.pay == null) { norate++; return; }
        counted++; pay += +info.pay || 0;
      });
      return { year: year, month: month, pay: r2(pay), counted: counted, history: history, norate: norate, unpaid: unpaid, pending: pending };
    }
    function earnedTileHtml(f) {
      f = f || { year: year0(), month: 'all' };
      var e = earnedYear(me().id, f.year, f.month), notes = [f.month === 'all' ? ('All of ' + e.year) : monthLabel(f.month)];
      if (e.norate) notes.push(e.norate + ' ticket' + (e.norate === 1 ? '' : 's') + ' not priced yet');
      var label = f.month === 'all' ? ('Earned in ' + e.year) : ('Earned in ' + monthLabel(f.month));
      return '<div class="stat s-loads lt-earned" id="lt-stat-earned">' + icon('chart', 'stat-ic') + '<b>' + money(e.pay) + '</b>' + esc(label) +
        '<small class="muted lt-earned-note" style="display:block;font-size:.72rem;font-weight:400">' + esc(notes.join(' · ')) + '</small></div>';
    }
    // ---------- list page ----------
    function listByMonth(list) {
      var groups = [], idx = {};
      (list || []).forEach(function (t) {
        var k = String(t.ticket_date || '').slice(0, 7) || 'unknown';
        if (!idx[k]) { idx[k] = { key: k, label: k === 'unknown' ? 'No date' : monthLabel(k), tickets: [] }; groups.push(idx[k]); }
        idx[k].tickets.push(t);
      });
      return groups;
    }
    function monthListHtml(list, colCount, head, rowFn, f) {
      if (!list.length) {
        return '<div class="card table-wrap" id="lt-list"><table class="tbl lt-list"><thead>' + head + '</thead><tbody><tr><td colspan="' + colCount + '" class="muted">No tickets for this filter. <a href="#/load/new">Add one</a>.</td></tr></tbody></table></div>';
      }
      var groups = listByMonth(list), A = admin();
      return '<div id="lt-list" class="lt-month-groups">' + groups.map(function (g) {
        var part = splitTickets(g.tickets, f), s = sum(part.main);
        var meta = s.n + ' ticket' + (s.n === 1 ? '' : 's') + ' · ' + n2(s.m3) + ' m³';
        if (A && s.amt) meta += ' · ' + money(s.amt);
        if (part.sep.length) meta += ' · + ' + part.sep.length + ' on ' + sepNames(part.sep) + ' (separate)';
        return '<details class="lt-month-block" data-month="' + esc(g.key) + '" open><summary><span class="lt-month-title">' + esc(g.label) + '</span> <span class="muted">' + meta + '</span></summary>' +
          '<div class="card table-wrap"><table class="tbl lt-list"><thead>' + head + '</thead><tbody>' + g.tickets.map(rowFn).join('') + '</tbody></table></div></details>';
      }).join('') + '</div>';
    }
    function pageList(q) {
      var f = readFilter(q), A = admin(), list = applyFilter(f), sp = splitTickets(list, f), tot = sum(sp.main), brk = A ? brokerageFor(sp.main) : null, afterBrk = A ? r2((tot.amt || 0) - (brk.amt || 0)) : null, monthView = f.view === 'month';
      var unitOpts = [['', 'All units']].concat(liveUnits().map(function (u) { return [u.id, u.unit_number + ' (' + u.type + ')']; }));
      var drivers = {}; all().forEach(function (t) { var k = driverKey(t); if (k && !drivers[k]) drivers[k] = t.driver_id ? driverLabel(t.driver_id, t.driver_name) : String(t.driver_name).trim(); });
      if (f.driver && !drivers[f.driver]) drivers[f.driver] = f.driver.indexOf('name:') === 0 ? f.driver.slice(5) : driverLabel(f.driver);
      var driverOpts = [['', 'All drivers']].concat(Object.keys(drivers).map(function (id) { return [id, drivers[id] || driverLabel(id)]; }).sort(function (a, b) { return a[1].localeCompare(b[1]); }));
      // drivers see the Driver dropdown with only their own name, already picked (Chad, Dec 20)
      if (!A) driverOpts = [[me().id, driverLabel(me().id) || me().name || 'Me']];
      var custOpts = [['', 'All customers']].concat(distinct('customer').map(function (c) { return [c, c]; }));
      var waiting = list.filter(function (t) { return t.status !== 'approved'; });
      var periodLbl = f.month === 'all' ? ('All months of ' + f.year) : monthLabel(f.month);
      var head = '<div class="page-head"><div><div class="eyebrow">' + (A ? (f.rv ? esc(rvLabel(f.rv)) : 'All units and drivers') : 'My loads') + '</div><h1>Load tickets <span class="muted">' + esc(periodLbl) + '</span></h1></div>' +
        '<div class="actions"><a class="btn" href="#/load/new' + (f.unit ? '?unit=' + f.unit : '') + '" id="lt-new">' + icon('plus') + ' New ticket</a>' +
        '<details class="more-menu"><summary class="btn sec">More</summary><div class="more-panel">' + (A ? '<a class="btn sec" href="#/load-rates" id="lt-rates-link">' + icon('settings') + ' Rates</a>' : '') +
        '<button class="btn sec" data-act="lt-export" id="lt-export">' + icon('download') + ' Export to Excel</button>' +
        (A ? '<button class="btn sec" data-act="lt-nordic-export" id="lt-nordic-export">' + icon('download') + ' Nordic invoice</button>' +
          '<button class="btn sec" data-act="lt-nordic-report" id="lt-nordic-report">' + icon('fileText') + ' Billing report</button>' +
          (rvSwitch(f) ? '<button class="btn sec" data-act="lt-csv" id="lt-csv">' + icon('download') + ' CSV</button><button class="btn sec" data-act="lt-print" id="lt-print">' + icon('fileText') + ' Print</button>' : '') : '') +
        '</div></details></div></div>';
      var prevM = shiftMonth(f.month === 'all' ? (f.year + '-01') : f.month, -1), nextM = shiftMonth(f.month === 'all' ? (f.year + '-12') : f.month, 1);
      var monthSel = f.month === 'all' ? 'all' : f.month;
      var filt = '<form data-form="lt-filter" class="filters card" id="lt-filter"><input type="hidden" name="view" value="' + (monthView ? 'month' : 'all') + '">' +
        '<div class="lt-month"><a class="btn sm sec" href="' + qs(f, { month: prevM, year: prevM.slice(0, 4) }) + '" id="lt-prev" aria-label="Previous month">‹</a>' +
        C.select('Year', 'year', yearOpts(), f.year).replace('<select', '<select data-lt-auto id="lt-year"') +
        C.select('Month', 'month', monthOptsInYear(f.year, true), monthSel).replace('<select', '<select data-lt-auto id="lt-month"') +
        '<a class="btn sm sec" href="' + qs(f, { month: nextM, year: nextM.slice(0, 4) }) + '" id="lt-next" aria-label="Next month">›</a>' +
        '<a class="btn sm ' + (f.month === 'all' ? '' : 'sec') + '" href="' + qs(f, { month: 'all', year: f.year }) + '" id="lt-allmonths">All months</a></div>' +
        C.select('Unit', 'unit', unitOpts, f.unit).replace('<select', '<select data-lt-auto') +
        C.select('Driver', 'driver', driverOpts, A ? f.driver : me().id).replace('<select', '<select data-lt-auto') +
        (monthView ? C.select('Customer', 'customer', custOpts, f.customer).replace('<select', '<select data-lt-auto') : '') +
        C.select('Status', 'status', [['', 'Any status'], ['submitted', 'Submitted'], ['approved', 'Approved']], f.status).replace('<select', '<select data-lt-auto') +
        C.field('Search', 'q', f.q, { placeholder: 'Customer or ticket #', extra: 'id="lt-search"' }) +
        '<button class="btn sm" id="lt-filter-go">Filter</button>' + ((f.unit || f.driver || f.customer || f.status || f.q || (f.month !== 'all' && !monthView)) ? '<a class="btn sm sec" href="' + qs({ view: f.view, year: f.year, month: monthView ? f.month : 'all' }) + '">Clear filters</a>' : '') + '</form>';
      var ovFromTiles = monthView ? qs({ view: 'all', year: f.year, month: f.month === 'all' ? 'all' : f.month, unit: f.unit || '' }) : '';
      var statTile = function (id, cls, ic, value, label, href, sub) {
        var inner = icon(ic, 'stat-ic') + '<b>' + value + '</b>' + label + (sub ? '<div class="tile-sub">' + sub + '</div>' : '');
        if (!href) return '<div class="stat ' + cls + '" id="' + id + '">' + inner + '</div>';
        return '<a class="stat ' + cls + '" id="' + id + '" href="' + href + '" data-drill="1" aria-label="' + label + ': open in ticket overview">' + inner + '</a>';
      };
      var stats = '<div class="stats lt-stats" id="lt-stats">' +
        statTile('lt-stat-tickets', 's-units', 'fileText', tot.n, 'Tickets', ovFromTiles) +
        statTile('lt-stat-m3', 's-comp', 'flask', n2(tot.m3), 'm³ hauled', ovFromTiles) +
        statTile('lt-stat-hours', 's-mine', 'clock', n2(tot.hours), 'Hours', ovFromTiles) +
        (monthView ? statTile('lt-stat-wait', 's-window2', 'stop', n2(tot.wait), 'Wait hours', ovFromTiles) + statTile('lt-stat-chain', 's-ca', 'wrench', tot.chain, 'Chain-ups', ovFromTiles) : '') +
        (A ? statTile('lt-amount', 's-loads', 'chart', money(tot.amt), 'Truck revenue', ovFromTiles, 'incl. FSC') +
          statTile('lt-brokerage', 's-loads', 'chart', money(brk.amt), 'Brokerage', ovFromTiles, '16% of ' + money(brk.base)) +
          statTile('lt-after-brokerage', 's-loads', 'chart', money(afterBrk), 'After brokerage', ovFromTiles, 'before GST') : earnedTileHtml(f)) + '</div>';
      var unitLink = function (k) { return qs(f, { unit: k }); }, drvLink = function (k) { return qs(f, { driver: k }); };
      var totals = monthView ? ('<div class="lt-grid">' + totTable(A ? 'By unit (truck)' : 'My totals by unit', byUnit(sp.main), 'lt-by-unit', unitLink) +
        (A ? totTable('By driver', byDriver(sp.main), 'lt-by-driver', drvLink) + totTable('By customer', byCustomer(sp.main), 'lt-by-customer', function (k) { return qs(f, { customer: k }); }) + totTable('By lane', byLane(sp.main), 'lt-by-lane') + totTable('By axles', byAxles(sp.main), 'lt-by-axles') : '') + (f.month === 'all' ? totTable('By month', byMonth(sp.main), 'lt-by-month', function (k) { return qs(f, { month: k }); }) : '') + '</div>') : '';
      var table;
      if (monthView) {
        var mHead = '<tr><th>Date</th><th>Ticket #</th>' + (A ? '<th>Driver</th>' : '') + '<th>Unit</th><th class="hide-sm">Customer</th><th class="hide-sm">From → To</th><th class="hide-sm hide-md">Product</th><th class="num hide-sm">Axles</th><th class="num">m³</th><th class="num">Hours</th><th class="num hide-sm">Wait h</th><th class="num hide-sm">Chain-ups</th>' + (A ? '<th class="num">Amount</th>' : '') + '<th>Status</th></tr>';
        table = '<h2>Tickets (' + list.length + ')' + (A && waiting.length ? ' <button class="btn sm sec" data-act="lt-approve-all" id="lt-approve-all">' + icon('check') + ' Approve ' + waiting.length + ' shown</button>' : '') + '</h2>' +
          monthListHtml(list, A ? 13 : 11, mHead, function (t) {
            return '<tr data-lt="' + t.id + '" data-act="lt-open"><td><a href="#/load/' + t.id + '"><b>' + esc(t.ticket_date) + '</b></a></td><td><a href="#/load/' + t.id + '">' + (esc(t.ticket_number) || '<span class="muted">—</span>') + '</a>' + ((t.photo_paths || []).length ? ' <span title="photo of the paper ticket">📷</span>' : '') + '</td>' +
              (A ? '<td>' + esc(driverLabel(t.driver_id, t.driver_name)) + '</td>' : '') +
              '<td>' + esc(unitLabel(t.unit_id)) + (t.trailer_id ? '<div class="muted">+ ' + esc(unitLabel(t.trailer_id)) + '</div>' : '') + sepPill(t, f) + '</td>' +
              '<td class="hide-sm">' + esc(t.customer || '') + (t.po_afe ? '<div class="muted">' + esc(t.po_afe) + '</div>' : '') + '</td>' +
              '<td class="hide-sm">' + esc(t.from_location || '') + (t.to_location ? ' → ' + esc(t.to_location) : '') + '</td><td class="hide-sm hide-md">' + esc(t.product || '') + '</td>' +
              '<td class="num hide-sm">' + (ticketAxles(t) != null ? ticketAxles(t) : '') + '</td>' +
              '<td class="num">' + n2(t.volume_m3) + '</td><td class="num">' + n2(t.hours) + '</td><td class="num hide-sm">' + n2(t.wait_hours) + '</td><td class="num hide-sm">' + (+t.chain_ups ? t.chain_ups : '') + '</td>' +
              (A ? '<td class="num">' + (hasMainRate(ratesFor(t)) ? money(amounts(t).total) : '<span class="muted">no rate</span>') + '</td>' : '') + '<td>' + statusPill(t) + ' ' + syncTag(t) + '</td></tr>';
          }, f) +
          '<p class="muted">Tickets are grouped by month. Export is an Excel workbook — one sheet per month, plus a Summary' + (A ? ' with Date, Ticket #, Unit, Driver, Customer, Hours, m³, Billed, FSC and Total.' : ', with editable rates after m³, Hours, Wait hours and Chain-ups, plus a Total, My % and My pay at the end of each row so you can estimate pay. Blank rows at the bottom of each month are included. It does not include company rates or dollar amounts.') + ' Export uses the filters on this screen.</p>';
      } else {
        var aHead = '<tr><th>Date</th><th>Ticket #</th><th>Unit</th>' + (A ? '<th>Driver</th>' : '') + '<th>Customer</th><th class="hide-sm">From → To</th><th class="num hide-sm">Axles</th><th>m³ / hours</th>' + (A ? '<th class="num">Amount</th>' : '') + '<th>Status</th></tr>';
        table = '<h2>All tickets (' + list.length + ')' + (A && waiting.length ? ' <button class="btn sm sec" data-act="lt-approve-all" id="lt-approve-all">' + icon('check') + ' Approve ' + waiting.length + ' shown</button>' : '') + '</h2>' +
          monthListHtml(list, A ? 10 : 8, aHead, function (t) {
            return '<tr data-lt="' + t.id + '" data-act="lt-open"><td><a href="#/load/' + t.id + '"><b>' + esc(t.ticket_date) + '</b></a></td><td><a href="#/load/' + t.id + '">' + (esc(t.ticket_number) || '<span class="muted">—</span>') + '</a>' + ((t.photo_paths || []).length ? ' <span title="photo of the paper ticket">📷</span>' : '') + '</td>' +
              '<td>' + esc(unitLabel(t.unit_id)) + (t.trailer_id ? '<div class="muted">+ ' + esc(unitLabel(t.trailer_id)) + '</div>' : '') + sepPill(t, f) + '</td>' +
              (A ? '<td>' + esc(driverLabel(t.driver_id, t.driver_name)) + '</td>' : '') +
              '<td>' + esc(t.customer || '') + '</td>' +
              '<td class="hide-sm">' + esc(t.from_location || '') + (t.to_location ? ' → ' + esc(t.to_location) : '') + '</td>' +
              '<td class="num hide-sm">' + (ticketAxles(t) != null ? ticketAxles(t) : '') + '</td>' +
              '<td>' + esc(qtyText(t)) + '</td>' +
              (A ? '<td class="num">' + (hasMainRate(ratesFor(t)) ? money(amounts(t).total) : '<span class="muted">no rate</span>') + '</td>' : '') +
              '<td>' + statusPill(t) + ' ' + syncTag(t) + '</td></tr>';
          }, f) +
          '<p class="muted">Every submitted ticket' + (A ? ' (all units)' : " you've entered") + ' in ' + esc(periodLbl) + ', grouped by month (newest first). Export is an Excel workbook — one sheet per month, plus a Summary' + (A ? ' with Date, Ticket #, Unit, Driver, Customer, Hours, m³, Billed, FSC and Total.' : ', with editable rates after m³, Hours, Wait hours and Chain-ups, plus a Total, My % and My pay at the end of each row, and no company rates or dollar amounts.') + ' Export uses the filters on this screen.</p>';
      }
      C.layout('Load tickets', (skippedBanner() || '') + head + viewTabs(f) + rvSwitch(f) + filt + sepBanner(f) + stats + historyMonthCard(f.month) + totals + sepCard(f, sp) + table);
    }

    // ---------- add / edit form ----------
    function pageForm(q, id) {
      var A = admin(), uid = me().id, t = id ? S().get('load_tickets', id) : null;
      if (id && (!t || (!A && t.driver_id !== uid))) return C.layout('Load ticket', '<h1>Load ticket</h1><div class="card muted">This ticket is not on this device (or it is not yours). <a href="#/loads">Back to tickets</a></div>');
      var locked = t && ((t.status === 'approved' && !A) || isHistory(t));
      if (!t) {
        var src = q.copy ? S().get('load_tickets', q.copy) : null, eq = C.myEquipToday();
        if (src && !A && src.driver_id !== uid) src = null;
        var last = sortT(all().filter(function (x) { return x.driver_id === uid && !isHistory(x); }))[0];
        t = { id: null, driver_id: src && A ? src.driver_id : uid, ticket_date: C.today(), loads: 1, chain_ups: 0, photo_paths: [],
          unit_id: q.unit && S().get('units', q.unit) && S().get('units', q.unit).type !== 'trailer' ? q.unit : src ? src.unit_id : eq && eq.truck_id ? eq.truck_id : last ? last.unit_id : null,
          trailer_id: src ? src.trailer_id : eq && (eq.trailer_ids || []).length ? eq.trailer_ids[0] : last ? last.trailer_id : null };
        if (src) ['customer', 'po_afe', 'from_location', 'to_location', 'product', 'volume_m3', 'axles'].forEach(function (k) { t[k] = src[k]; });
        if (t.axles == null) { t.axles = suggestAxles(t); t._axleSuggested = t.axles != null; }
      } else if (t.axles == null) {
        t.axles = suggestAxles(t); t._axleSuggested = t.axles != null;
      }
      if (!(C.isRerender() && DRAFT && DRAFT.id === (t.id || 'new'))) DRAFT = { id: t.id || 'new', files: [], keep: (t.photo_paths || []).slice() };
      var title = t.id ? 'Load ticket ' + (t.ticket_number || t.ticket_date) : 'New load ticket';
      if (locked) return pageView(t);
      var truckOpts = [['', '— pick truck —']].concat(trucks().map(function (u) { return [u.id, u.unit_number + (u.make ? ' — ' + u.make : '')]; }));
      var trailerOpts = [['', '— none —']].concat(trailers().map(function (u) { return [u.id, u.unit_number + (u.tank_spec ? ' — ' + u.tank_spec : '')]; }));
      var drivers = S().list('profiles').filter(function (p) { return p.active || p.id === t.driver_id; }).map(function (p) { return [p.id, p.full_name || p.email]; }).sort(function (a, b) { return a[1].localeCompare(b[1]); });
      var keepHtml = DRAFT.keep.length ? '<div class="muted" style="margin-top:.4rem">Photos on file (untick to remove):</div><div class="lt-photos">' + DRAFT.keep.map(function (p, n) {
        return '<label class="check"><input type="checkbox" name="lt_keep_' + n + '" data-lt-keep="' + n + '" checked> ' + C.photoTag(p) + '</label>'; }).join('') + '</div>' : '';
      C.layout(title, '<div class="page-head"><div><div class="eyebrow"><a href="' + listReturn(t) + '">Load tickets</a></div><h1>' + esc(title) + '</h1></div>' + (t.id ? '<div>' + statusPill(t) + ' ' + syncTag(t) + '</div>' : '') + '</div>' +
        '<form data-form="lt" data-id="' + (t.id || '') + '" class="card" id="lt-form"><input type="hidden" name="again" value="">' +
        '<div class="lt-upload" id="lt-upload"><label class="btn photo-btn" id="lt-upload-btn">' + icon('camera') + ' Upload ticket<input type="file" accept="image/*" capture="environment" data-lt-file hidden></label><p class="muted" id="lt-upload-hint">Takes a photo of the paper ticket and fills what it can. Check each field — nothing is saved until you press Save.</p><div class="photo-row"><span class="thumbs" id="lt-thumbs"></span></div><div id="lt-ocr" class="ocr-box" aria-live="polite" hidden></div>' + keepHtml + '</div>' +
        '<div class="grid">' +
        C.field('Date *', 'ticket_date', t.ticket_date || C.today(), { type: 'date', required: true }) +
        C.field('Ticket #', 'ticket_number', t.ticket_number || '', { placeholder: 'number on the paper ticket', extra: 'autocapitalize="characters"' }) +
        (A ? C.select('Driver *', 'driver_id', drivers, t.driver_id) : '') +
        C.select('Truck *', 'unit_id', truckOpts, t.unit_id || '') + C.select('Trailer', 'trailer_id', trailerOpts, t.trailer_id || '') +
        axleSelect(t.axles, !!t._axleSuggested) +
        C.field('Customer', 'customer', t.customer || '', { placeholder: 'operator / customer', extra: 'list="lt-customers" autocomplete="off"' }) +
        C.field('PO / AFE / cost centre', 'po_afe', t.po_afe || '', {}) +
        C.field('From (LSD / site)', 'from_location', t.from_location || '', { placeholder: 'e.g. 12-34-056-07W5', extra: 'list="lt-from" autocomplete="off"' }) +
        C.field('To (facility / LSD)', 'to_location', t.to_location || '', { placeholder: 'disposal / facility', extra: 'list="lt-to" autocomplete="off"' }) +
        C.field('Product / fluid', 'product', t.product || '', { extra: 'list="lt-products" autocomplete="off"' }) +
        C.field('Volume (m³)', 'volume_m3', t.volume_m3 == null ? '' : t.volume_m3, { type: 'number', step: '0.01', extra: 'min="0" max="1000" inputmode="decimal"' }) +
        C.field('Hours', 'hours', t.hours == null ? '' : t.hours, { type: 'number', step: '0.01', hint: 'hours worked, entered by hand', extra: 'min="0" max="48" inputmode="decimal"' }) +
        C.field('Wait hours', 'wait_hours', t.wait_hours == null ? '' : t.wait_hours, { type: 'number', step: '0.25', hint: 'waiting on location (not in hours)', extra: 'min="0" max="48" inputmode="decimal"' }) +
        C.field('Chain-ups', 'chain_ups', t.chain_ups || 0, { type: 'number', step: '1', hint: 'how many', extra: 'min="0" max="20" inputmode="numeric"' }) +
        '</div><div class="timer-row"><button type="button" class="btn sm sec" data-act="timer-toggle" id="lt-timer-toggle">' + icon('clock') + ' <span data-timer-label>' + (window.FleetTimer && window.FleetTimer.isOn() ? 'Hide timer' : 'Show timer') + '</span></button><span class="muted">Floating timer — fills Hours to the nearest half hour.</span></div>' + C.field('Notes', 'notes', t.notes || '', { type: 'textarea', placeholder: 'wait time and why, extra charges, anything the office should know' }) +
        driverPayBox(t) +
        (A && t.status !== 'approved' && !canApprove(t) ? needRateBanner(t, 'lt-need-rate') : '') + (A ? ratesPanel(t) : '') +
        datalist('lt-customers', distinct('customer')) + datalist('lt-from', locHints(t.customer, 'from')) + datalist('lt-to', locHints(t.customer, 'to')) + datalist('lt-products', PRODUCTS.concat(distinct('product').filter(function (p) { return PRODUCTS.indexOf(p) < 0; }))) +
        '<div class="actions"><button class="btn" id="lt-save">' + icon('check') + ' Save ticket</button>' + (t.id ? '' : '<button type="button" class="btn sec" data-act="lt-save-again" id="lt-save-again">Save &amp; add another</button>') + '<button type="button" class="btn sec" data-act="lt-discard" id="lt-discard">' + (t.id ? 'Discard changes' : 'Discard') + '</button>' +
        (t.id ? '<a class="btn sec" href="#/load/new?copy=' + t.id + '">Copy to new ticket</a>' : '') +
        (t.id && A ? (t.status === 'approved' ? '<button type="button" class="btn sec" data-act="lt-unapprove" data-id="' + t.id + '">Mark not approved</button>' : '<button type="button" class="btn sec" data-act="lt-approve" data-id="' + t.id + '" id="lt-approve">' + icon('check') + ' Approve</button>') : '') +
        (t.id ? '<button type="button" class="btn sec danger" data-act="lt-delete" data-id="' + t.id + '" id="lt-delete">Delete</button>' : '') + '</div>' +
        (t.id && t.approved_by ? '<p class="muted">Approved by ' + esc(C.driverName(t.approved_by, t.approved_by_name)) + ' ' + esc(C.fmtDT(t.approved_at)) + '.</p>' : '') +
        '</form><p class="muted">Saved on this phone first and uploaded when there is service. Only you and the office can see your tickets.</p>');
      thumbs(); ocrPaint(); paintDriverPay();
    }
    // office only: what this ticket is charged at, with an optional special rate just for this ticket
    function chargesEditor(list, prefix) {
      list = list && list.length ? list : [{ name: '', amount: '', unit: 'flat', auto: false }];
      return '<div class="lt-oc" id="' + prefix + 'list">' + list.map(function (c, i) {
        return '<div class="lt-oc-row" data-oc="' + i + '">' +
          '<input name="' + prefix + 'name_' + i + '" value="' + esc(c.name || '') + '" placeholder="Charge name (disposal, pad…)" aria-label="Charge name">' +
          '<input name="' + prefix + 'amount_' + i + '" type="number" step="0.01" min="0" max="100000" inputmode="decimal" value="' + (c.amount == null ? '' : c.amount) + '" placeholder="$" aria-label="Amount">' +
          '<select name="' + prefix + 'unit_' + i + '" aria-label="Unit">' + OC_UNITS.map(function (u) { return '<option value="' + u[0] + '"' + (c.unit === u[0] ? ' selected' : '') + '>' + esc(u[1]) + '</option>'; }).join('') + '</select>' +
          '<label class="check"><input type="checkbox" name="' + prefix + 'auto_' + i + '"' + (c.auto ? ' checked' : '') + '> Auto</label>' +
          '<button type="button" class="btn sm sec" data-act="lt-oc-remove" data-prefix="' + prefix + '" data-n="' + i + '" aria-label="Remove charge">✕</button></div>';
      }).join('') + '</div><button type="button" class="btn sm sec" data-act="lt-oc-add" data-prefix="' + prefix + '" id="' + prefix + 'add">Add a charge</button>';
    }
    function readCharges(f, prefix) {
      var out = [], i = 0;
      while (f.querySelector('[name="' + prefix + 'name_' + i + '"]')) {
        var name = C.str(f.elements[prefix + 'name_' + i].value), amount = C.num(f.elements[prefix + 'amount_' + i].value);
        var unit = f.elements[prefix + 'unit_' + i] ? f.elements[prefix + 'unit_' + i].value : 'flat';
        var auto = !!(f.elements[prefix + 'auto_' + i] && f.elements[prefix + 'auto_' + i].checked);
        if (name && amount != null) out.push({ name: name, amount: amount, unit: OC_SHORT[unit] ? unit : 'flat', auto: auto });
        i++;
      }
      return out;
    }
    function ratesPanel(t) {
      var o = t.id ? S().get('load_ticket_rates', t.id) : null, r = ratesFor(t) || { basis: 'both', fsc_type: 'none', other_charges: [] }, a = t.id ? amounts(t) : null;
      var v = function (x) { return x == null ? '' : x; }, nf = function (l, n, x) { return C.field(l, n, v(x), { type: 'number', step: '0.01', extra: 'min="0" max="100000" inputmode="decimal"' }); };
      var live = liveRates(t), unk = live && live.confidence === 'unknown';
      var auto = matchLane(t), lanes = lanesFor(t.customer), picked = o && (o.source === 'lane' || o.source === 'approved' || (o.source === 'override' && o.lane_id)) ? o.lane_id : (o && o.source === 'override' ? '' : (auto ? auto.id : 'auto'));
      var used = r.lane ? laneLabel(r.lane) : ((r.lane_from != null || r.lane_to != null) ? laneLabel({ from_location: r.lane_from, to_location: r.lane_to }) : '');
      var laneNote = o && o.source === 'override' && !o.lane_id ? 'Special rates are being used instead of a lane.' : (used ? 'Using lane <b>' + esc(used) + '</b> (lane billing overrides the customer card; wait, chain-up and other charges still come from the card).' : (lanes.length ? 'No lane matches this from/to — using the customer card.' : 'No lanes on file for this customer — using the customer card.'));
      if (auto && used && o && (o.source === 'lane' || (o.source === 'override' && o.lane_id)) && o.lane_id !== auto.id) laneNote = 'Office picked lane <b>' + esc(used) + '</b> (auto-match would be ' + esc(laneLabel(auto)) + '). ' + 'Lane billing overrides the customer card; wait, chain-up and other charges still come from the card.';
      if (!o && auto) laneNote = 'Auto-matched lane <b>' + esc(laneLabel(auto)) + '</b> (exact match beats a one-sided match; lane billing overrides the customer card). Wait, chain-up and other charges still come from the card.';
      var laneOpts = [['auto', auto ? 'Auto — ' + laneLabel(auto) : 'Auto — customer card (no matching lane)']].concat(lanes.map(function (l) { return [l.id, laneLabel(l) + ' · ' + (BASIS_SHORT[l.basis] || l.basis) + (l.rate_m3 != null ? ' · ' + money(l.rate_m3) + '/m³' : '') + (l.rate_hour != null ? ' · ' + money(l.rate_hour) + '/hr' : '')]; }));
      var priced = a && hasMainRate(a.rates);
      var breakdown = priced ? esc(rateSrcLabel(a.rates)) + ': ' + money(a.vol) + ' volume + ' + money(a.hr) + ' hourly + ' + money(a.wait) + ' wait + ' + money(a.chain) + ' chain-ups + ' + money(a.fsc) + ' FSC + ' + money(a.other) + ' other = <b>' + money(a.total) + '</b> (as last saved)' : (t.id ? 'No rate — no matching lane (and no customer hourly rate), so this ticket has no amount. It is not priced at a default per-m³ rate.' : 'Rates come from a matching lane, else the customer card, on the Rates page once the ticket is saved.');
      if (t.id && !priced && !(o && o.source === 'override' && !o.lane_id)) {
        laneNote = 'No matching lane rate — flagged as no rate, with no amount, until the office adds a lane or a customer rate.';
      }
      return '<fieldset class="lt-rates" id="lt-rates"><legend>Rates and amount (office only)</legend>' +
        '<p class="muted" style="margin-top:0">' + breakdown + '</p>' +
        '<p class="muted" id="lt-lane-used">' + laneNote + '</p>' +
        (lanes.length || true ? C.select('Lane', 'lt_lane', laneOpts, picked === '' || picked == null ? 'auto' : picked) : '') +
        (unk ? '<p class="muted" id="lt-rate-unknown">These customer rates are marked <b>unknown / manual</b>' + (live.rate_source ? ' (' + esc(live.rate_source) + ')' : '') + '. Update them when a rate sheet is on file.</p>' : '') +
        '<label class="check"><input type="checkbox" name="ov_on"' + (o && o.source === 'override' && !o.lane_id ? ' checked' : '') + '> Use special rates for this ticket</label>' +
        '<div class="grid">' + C.select('Billing', 'ov_basis', BASIS, r.basis) + nf('$ per m³', 'ov_rate_m3', r.rate_m3) + nf('$ per hour', 'ov_rate_hour', r.rate_hour) + nf('$ per wait hour', 'ov_rate_wait', r.rate_wait) + nf('$ per chain-up', 'ov_chain', r.chainup_charge) +
        C.select('Fuel surcharge', 'ov_fsc_type', FSC_TYPES, r.fsc_type || 'none') + nf('FSC value', 'ov_fsc_value', r.fsc_value) + C.field('FSC effective date', 'ov_fsc_effective', r.fsc_effective || '', { type: 'date' }) + '</div>' +
        '<label>Other charges</label><p class="muted" style="margin:.2rem 0 .4rem">Auto charges come from the customer rate and can be turned off. Add a manual charge for anything not on the rate card.</p>' + chargesEditor(r.other_charges, 'oc_') +
        (o && o.source === 'approved' ? '<p class="muted">These rates were locked when the ticket was approved (including FSC and other charges). Tick the box and save to change them for this ticket only.</p>' : '') + '</fieldset>';
    }
    function pageView(t) {
      var row = function (l, v) { return v === '' || v == null ? '' : '<tr><th>' + esc(l) + '</th><td>' + esc(v) + '</td></tr>'; };
      C.layout('Load ticket', '<div class="page-head"><div><div class="eyebrow"><a href="' + listReturn(t) + '">Load tickets</a></div><h1>Load ticket ' + esc(t.ticket_number || t.ticket_date) + '</h1></div><div>' + statusPill(t) + '</div></div>' +
        (isHistory(t) ? '<div class="flash ok" id="lt-locked">Imported history from the Nordic invoices — verified and locked. It cannot be edited from the app.</div>'
          : '<div class="flash ok" id="lt-locked">Approved by the office' + (t.approved_by ? ' (' + esc(C.driverName(t.approved_by, t.approved_by_name)) + ')' : '') + ' — this ticket is locked. Ask the office if something needs changing.</div>') +
        '<div class="card table-wrap"><table class="tbl lt-kv">' + row('Date', t.ticket_date) + row('Ticket #', t.ticket_number) + row('Truck', unitLabel(t.unit_id)) + row('Trailer', unitLabel(t.trailer_id)) + row('Customer', t.customer) + row('PO / AFE', t.po_afe) +
        row('From', t.from_location) + row('To', t.to_location) + row('Product', t.product) + row('Volume (m³)', n2(t.volume_m3)) + row('Axles', t.axles != null ? t.axles + ' axles' : '') + row('Hours', n2(t.hours)) + row('Wait hours', n2(t.wait_hours)) + row('Chain-ups', t.chain_ups ? t.chain_ups : '') + row('Notes', t.notes) + '</table>' +
        ((t.photo_paths || []).length ? '<div class="lt-photos">' + t.photo_paths.map(function (p) { return C.photoTag(p); }).join('') + '</div>' : '') + '</div>' +
        (isHistory(t) && admin() ? historyBillingHtml(t) : '') +
        (isHistory(t) && !admin() ? driverPayBox(t) : '') +
        (isHistory(t) ? '' : '<div class="actions"><a class="btn sec" href="#/load/new?copy=' + t.id + '">Copy to new ticket</a></div>'));
    }

    // ---- photo-to-autofill: reads the picked photo on the device and fills the form; the driver checks it and presses Save ----
    var ocrSeq = 0, ocrChain = Promise.resolve();
    var OCR_LABEL = { ticket_number: 'Ticket #', ticket_date: 'Date', driver_id: 'Driver', unit_id: 'Truck', trailer_id: 'Trailer', customer: 'Customer', po_afe: 'PO / AFE', from_location: 'From', to_location: 'To', product: 'Product', volume_m3: 'Volume', hours: 'Hours', wait_hours: 'Wait hours', chain_ups: 'Chain-ups', axles: 'Axles', notes: 'Notes' };
    var OCR_NEED = ['ticket_date', 'ticket_number', 'unit_id', 'customer', 'from_location', 'to_location', 'product', 'volume_m3', 'hours', 'wait_hours', 'chain_ups'];
    function ocrUnitKey(s) { return String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); }
    function ocrMatchUnit(raw, kind) {
      var k = ocrUnitKey(raw); if (!k) return null;
      var list = (kind === 'trailer' ? trailers() : trucks()).filter(function (u) { return ocrUnitKey(u.unit_number) === k; });
      return list.length === 1 ? list[0] : null;
    }
    function ocrCtx() {
      var cards = S().list('customer_rates').filter(function (r) { return !r.is_default && r.customer; }).map(function (r) { return r.customer; });
      var cust = distinct('customer').concat(cards.filter(function (c) { return distinct('customer').indexOf(c) < 0; }));
      return { customers: cust, locations: distinct('from_location').concat(distinct('to_location')),
        products: PRODUCTS.filter(function (p) { return p !== 'Other'; }).concat(distinct('product').filter(function (p) { return PRODUCTS.indexOf(p) < 0; })),
        units: liveUnits().map(function (u) { return { id: u.id, unit_number: u.unit_number, type: u.type }; }),
        drivers: S().list('profiles').filter(function (p) { return p.active; }).map(function (p) { return { id: p.id, name: p.full_name || p.email }; }),
        today: new Date() };
    }
    function ocrState() { return DRAFT && DRAFT.ocr; }
    function ocrPaint() {
      var box = document.getElementById('lt-ocr'), o = ocrState(); if (!box) return;
      if (!o || !window.FleetOcr) { box.hidden = true; box.innerHTML = ''; return; }
      var last = DRAFT.files[DRAFT.files.length - 1], again = last ? '<button type="button" class="btn sm sec" data-act="lt-ocr">Read photo again</button>' : '', h = '';
      if (o.state === 'reading') h = '<b>Reading the photo…</b> ' + (o.progress ? Math.round(o.progress * 100) + '%' : '') + '<div class="muted">The first time, the reader downloads once (about 12 MB). Keep filling in the form meanwhile.</div>';
      else if (o.state === 'error') h = '<b>Could not read the photo.</b> ' + esc(o.error || '') + '<div class="actions">' + again + '</div>';
      else if (o.state === 'done') {
        var names = Object.keys(o.filled || {}).map(function (k) { return OCR_LABEL[k]; });
        var nSug = Object.keys(o.suggest || {}).filter(function (k) { return !o.suggest[k].done; }).length;
        h = !names.length && nSug ? '<b>Nothing was filled from the photo.</b><div class="muted">The readings below were not clear enough to fill in, or the field was already filled.</div>' : names.length
          ? '<b>Filled ' + names.length + ' field' + (names.length === 1 ? '' : 's') + ' from the photo:</b> ' + esc(names.join(', ')) + '.<div class="muted">Highlighted below — check each one against the paper ticket. Nothing is saved until you press Save.' + (o.kept && o.kept.length ? ' Left alone (you already filled): ' + esc(o.kept.join(', ')) + '.' : '') + '</div>'
          : '<b>Could not pick any details out of that photo.</b><div class="muted">Printed or typed tickets read best; handwriting often will not. Lay the ticket flat in good light, fill the frame, and try again, or fill the form by hand.' + (o.kept && o.kept.length ? ' (Fields you already filled were left alone.)' : '') + '</div>';
        var sug = o.suggest || {};
        var sugKeys = Object.keys(sug).filter(function (k) { return !sug[k].done; });
        if (sugKeys.length) {
          h += '<div class="ocr-suggest" id="lt-ocr-suggest"><b>Not filled — please check these against the paper ticket:</b>' + sugKeys.map(function (k) {
            var g = sug[k];
            return '<div class="ocr-sug-row" style="display:flex;align-items:center;gap:.5rem;margin-top:.3rem;flex-wrap:wrap"><span style="flex:1 1 12rem">' + esc(OCR_LABEL[k] || k) + ': <b>' + esc(g.show) + '</b>' +
              (g.why ? ' <span class="muted">(' + esc(g.why) + ')</span>' : '') + '</span>' +
              '<button type="button" class="btn sm" data-act="lt-ocr-accept" data-k="' + k + '">Use</button>' +
              '<button type="button" class="btn sm sec" data-act="lt-ocr-skip" data-k="' + k + '">Skip</button></div>';
          }).join('') + '</div>';
        }
        h += '<div class="actions">' + (names.length ? '<button type="button" class="btn sm sec" data-act="lt-ocr-undo">Undo autofill</button>' : '') + again + '</div>';
      }
      box.innerHTML = h; box.hidden = !h;
      var f = document.getElementById('lt-form');
      if (f) f.querySelectorAll('label.ocr-miss').forEach(function (lab) { lab.classList.remove('ocr-miss'); });
      if (f && o.filled) Object.keys(o.filled).forEach(function (k) { var el = f.elements[k], lab = el && el.closest && el.closest('label'); if (lab && !o.cleared[k]) { lab.classList.add(o.filled[k].flag ? 'ocr-check' : 'ocr-filled'); lab.classList.add('ocr-filled'); if (o.filled[k].note) lab.setAttribute('data-ocr-note', o.filled[k].note); } });
      if (f && o.state === 'done') OCR_NEED.forEach(function (k) {
        var el = f.elements[k], lab = el && el.closest && el.closest('label');
        var blank = el && String(el.value || '').trim() === '';
        if (k === 'chain_ups' && el && String(el.value || '').trim() === '0' && !(o.filled && o.filled[k])) blank = true;
        if (lab && el && blank && !(o.filled && o.filled[k])) lab.classList.add('ocr-miss');
      });
      paintDriverPay();
    }
    function ocrRun(file, force) {
      if (!window.FleetOcr || !DRAFT || !file.orig) return;
      var d = DRAFT, o = d.ocr = d.ocr || { filled: {}, cleared: {}, old: {} };
      o.state = 'reading'; o.progress = 0; o.error = ''; o.kept = [];
      ocrPaint();
      ocrChain = ocrChain.then(function () {
        if (DRAFT !== d) return;
        return window.FleetOcr.scan(file.orig, ocrCtx(), function (p) { o.progress = p; var b = document.getElementById('lt-ocr'); if (b && DRAFT === d && o.state === 'reading') ocrPaint(); }).then(function (res) {
          if (DRAFT !== d) return;
          ocrApply(res, file, force);
        });
      }).catch(function (er) { if (DRAFT !== d) return; o.state = 'error'; o.error = (er && er.message) || 'Something went wrong.'; ocrPaint(); });
    }
    // Photo reader sample (Chad, Dec 24: 'Can you improve the picture info scraper').
    // Only these fields are read from the photo, and only when the read is confident. Rates, FSC, other charges and every money
    // field are never touched. Anything unsure is offered as a suggestion to accept, never saved silently. A value already in the
    // form is never overwritten.
    var OCR_ALLOW = { ticket_number: 1, ticket_date: 1, customer: 1, from_location: 1, to_location: 1, volume_m3: 1, hours: 1 };
    function ocrShow(k, v) { return k === 'volume_m3' ? v + ' m³' : String(v); }
    function ocrApply(res, file, force) {
      var o = DRAFT.ocr, f = document.getElementById('lt-form'), isNew = !DRAFT.id || DRAFT.id === 'new';
      o.kept = []; if (!f) { o.state = 'done'; return; }
      var fields = res.fields || {};
      o.suggest = {};
      // High confidence only: Tesseract's own confidence for the word(s) the value came from must be at least 75,
      // and a volume must be a believable tanker load (10-60 m³). Anything else becomes a suggestion.
      var ocrLines = (res.raw && res.raw.lines) || [];
      function ocrConf(k, v) {
        var want = String(v.value), best = null;
        ocrLines.forEach(function (L) {
          (L.words || []).forEach(function (w) {
            var t = String(w.text || '');
            var hit = (k === 'ticket_number' || k === 'volume_m3' || k === 'hours') ? (t.replace(/[^0-9.]/g, '') === want) : (t.toLowerCase().indexOf(want.toLowerCase().slice(0, 4)) >= 0);
            if (hit && typeof w.conf === 'number' && (best == null || w.conf > best)) best = w.conf;
          });
        });
        return best;
      }
      Object.keys(fields).forEach(function (k) {
        var v0 = fields[k]; if (!v0 || !OCR_ALLOW[k]) return;
        if (!v0.flag) {
          var cf = ocrConf(k, v0);
          if (cf != null && cf < 75) { v0.flag = 'check'; v0.note = 'hard to read on this photo'; }
          if (k === 'ticket_number' && !/^\d{5,7}$/.test(String(v0.value))) { v0.flag = 'check'; v0.note = 'does not look like a ticket number'; }
          if (k === 'volume_m3' && !(+v0.value >= 10 && +v0.value <= 60)) { v0.flag = 'check'; v0.note = 'not a usual tanker volume'; }
          if ((k === 'from_location' || k === 'to_location') && !/^\d{2}-\d{2}-\d{3}-\d{2}W[1-6]$/i.test(String(v0.value))) { v0.flag = 'check'; v0.note = 'not a full LSD'; }
        }
      });
      Object.keys(fields).forEach(function (k) {
        var el = f.elements[k], v = fields[k];
        if (!OCR_ALLOW[k] || !el || v.value == null || v.value === '') return;
        if (k === 'customer' && v.flag && /new customer/.test(v.note || '')) return; // an unknown, unsure customer name is junk more often than not: leave blank
        var cur = String(el.value || '').trim();
        var mine = o.filled[k] && o.filled[k].file === file.id && !(o.cleared[k]);
        var defaultDate = k === 'ticket_date' && isNew && !(DRAFT.touched && DRAFT.touched[k]) && !o.filled[k];
        var blank = cur === '' || defaultDate || mine;
        if (!blank) {
          // already entered: keep it; if the photo says something else, offer it
          if (String(v.value) !== cur) { o.kept.push(OCR_LABEL[k]); o.suggest[k] = { value: String(v.value), show: ocrShow(k, v.value), why: 'already entered: ' + ocrShow(k, cur) }; }
          return;
        }
        if (v.flag) { // unsure read: suggest, do not fill
          o.suggest[k] = { value: String(v.value), show: ocrShow(k, v.value), why: v.note || 'not sure of this reading' };
          return;
        }
        if (!(k in o.old)) o.old[k] = el.value;
        el.value = String(v.value);
        el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true }));
        o.filled[k] = { file: file.id, flag: '', note: v.note || '' }; delete o.cleared[k];
      });
      o.state = 'done'; C.setDirty(true); ocrPaint();
    }
    C.acts['lt-ocr-accept'] = function (btn) {
      var o = ocrState(), f = document.getElementById('lt-form'), k = btn.dataset.k; if (!o || !f || !o.suggest || !o.suggest[k]) return;
      var el = f.elements[k]; if (!el) return;
      if (!(k in o.old)) o.old[k] = el.value;
      el.value = o.suggest[k].value;
      el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true }));
      o.filled[k] = { file: 0, flag: '', note: '' }; delete o.cleared[k];
      o.suggest[k].done = 1; C.setDirty(true); ocrPaint();
    };
    C.acts['lt-ocr-skip'] = function (btn) {
      var o = ocrState(), k = btn.dataset.k; if (!o || !o.suggest || !o.suggest[k]) return;
      o.suggest[k].done = 1; ocrPaint();
    };
    function ocrUndo() {
      var o = ocrState(), f = document.getElementById('lt-form'); if (!o || !f) return;
      Object.keys(o.filled).forEach(function (k) {
        var el = f.elements[k]; if (!el) return;
        if (k in o.old) { el.value = o.old[k]; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); }
        var lab = el.closest('label'); if (lab) { lab.classList.remove('ocr-filled', 'ocr-check', 'ocr-miss'); lab.removeAttribute('data-ocr-note'); }
      });
      o.filled = {}; o.old = {}; o.cleared = {}; o.suggest = {}; o.state = 'done'; o.kept = []; ocrPaint(); C.toast('Autofill undone.');
    }
    // a field the driver edits is theirs: stop highlighting it and never overwrite it
    document.addEventListener('input', function (e) {
      var t = e.target; if (!e.isTrusted || !t || !t.name || !t.closest || !t.closest('#lt-form') || !DRAFT) return;
      (DRAFT.touched = DRAFT.touched || {})[t.name] = 1;
      var o = DRAFT.ocr, lab = t.closest('label');
      if (o && o.filled && o.filled[t.name]) { o.cleared[t.name] = 1; delete o.filled[t.name]; }
      if (lab) { lab.classList.remove('ocr-filled', 'ocr-check', 'ocr-miss'); lab.removeAttribute('data-ocr-note'); }
    }, true);
    document.addEventListener('change', function (e) {
      var t = e.target; if (!e.isTrusted || !t || !t.name || !t.closest || !t.closest('#lt-form') || !DRAFT || t.type === 'file') return;
      (DRAFT.touched = DRAFT.touched || {})[t.name] = 1;
      var o = DRAFT.ocr, lab = t.closest('label');
      if (o && o.filled && o.filled[t.name]) { o.cleared[t.name] = 1; delete o.filled[t.name]; }
      if (lab) { lab.classList.remove('ocr-filled', 'ocr-check', 'ocr-miss'); lab.removeAttribute('data-ocr-note'); }
    }, true);
    // v93 fix (bug 37d12965, Brandon, Dec 23: 'When taking a picture of BOL the photo does not upload and have to do it a second time').
    // On Android the camera sends the app to the background; coming back starts a sync, and if new data arrives while the camera is
    // still open the ticket form is redrawn with a NEW file input. The photo then lands on the old input, which is no longer on the
    // page, so its change event never reaches the document listener and the photo is dropped. So each ticket file input also gets
    // its own change listener, which still fires after the input has been replaced. The photo is taken once: whichever listener runs first clears the input.
    function ltTakeFile(t) {
      var file = t.files[0]; t.value = ''; if (!file || !DRAFT) return;
      if (file.type && !/^image\//.test(file.type)) return C.toast('Please choose a photo.');
      C.compressImage(file).then(function (b) { if (!DRAFT) return; var f = { blob: b, url: URL.createObjectURL(b), orig: file, id: ++ocrSeq }; DRAFT.files.push(f); C.setDirty(true); thumbs(); ocrRun(f); }).catch(function (er) { C.toast(er.message); });
    }
    function ltBindFile() {
      var inp = document.querySelector('#lt-form input[data-lt-file]'); if (!inp || inp.__ltBound) return;
      inp.__ltBound = true;
      inp.addEventListener('change', function () { if (DRAFT) ltTakeFile(inp); });
    }
    function thumbs() {
      ltBindFile();
      var el = document.getElementById('lt-thumbs'); if (!el || !DRAFT) return;
      el.innerHTML = DRAFT.files.map(function (f, n) { return '<span class="thumb-wrap"><img class="thumb" src="' + f.url + '" alt=""><button type="button" class="thumb-x" data-act="lt-file-remove" data-n="' + n + '">✕</button></span>'; }).join('');
    }
    document.addEventListener('change', function (e) {
      var t = e.target; if (!t || !t.hasAttribute) return;
      if (t.hasAttribute('data-lt-csv')) { var file = t.files && t.files[0]; t.value = ''; if (file) importCsvFile(file); return; }
      if (t.hasAttribute('data-lt-lane-csv')) { var file = t.files && t.files[0]; t.value = ''; if (file) importLaneCsvFile(file); return; }
      if (t.name === 'customer' && t.closest('#lt-form')) {
        var from = document.getElementById('lt-from'), to = document.getElementById('lt-to'), cust = t.value;
        function fill(el, items) { if (!el) return; el.innerHTML = items.map(function (v) { return '<option value="' + esc(v) + '">'; }).join(''); }
        fill(from, locHints(cust, 'from')); fill(to, locHints(cust, 'to'));
      }
      if ((t.name === 'unit_id' || t.name === 'trailer_id') && t.closest('#lt-form')) {
        var f = t.closest('form'), sel = f && f.elements.axles;
        if (sel && (sel.getAttribute('data-axle-suggested') === '1' || !sel.value)) {
          var c = comboAxles(f.elements.unit_id && f.elements.unit_id.value, f.elements.trailer_id && f.elements.trailer_id.value);
          if (c) {
            if (![].some.call(sel.options, function (o) { return o.value === String(c); })) sel.appendChild(new Option(c + ' axles', String(c)));
            sel.value = String(c); sel.setAttribute('data-axle-suggested', '1');
          }
        }
      }
      if (t.name === 'axles' && t.closest('#lt-form')) t.removeAttribute('data-axle-suggested');
      if (t.hasAttribute('data-lt-auto')) { var f = t.closest('form'); if (f) { if (f.requestSubmit) f.requestSubmit(); else f.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true })); } return; }
      if (!t.hasAttribute('data-lt-file') || !DRAFT) return;
      ltTakeFile(t);
    });
    C.acts['lt-file-remove'] = function (el) { if (DRAFT) { DRAFT.files.splice(+el.dataset.n, 1); thumbs(); ocrPaint(); } };
    C.acts['lt-ocr'] = function () { var f = DRAFT && DRAFT.files[DRAFT.files.length - 1]; if (f) ocrRun(f, true); };
    C.acts['lt-ocr-undo'] = function () { ocrUndo(); };
    // other-charges editor (customer rate card and per-ticket special rate): "Add a charge" and the remove (✕) button
    function ocRows(list) { return list ? [].slice.call(list.querySelectorAll('.lt-oc-row')) : []; }
    function ocRenumber(list, prefix) {
      ocRows(list).forEach(function (row, i) {
        row.setAttribute('data-oc', i);
        [].slice.call(row.querySelectorAll('[name]')).forEach(function (el) { el.name = el.name.replace(/_\d+$/, '_' + i); });
        var rm = row.querySelector('[data-act="lt-oc-remove"]'); if (rm) rm.setAttribute('data-n', i);
      });
    }
    C.acts['lt-oc-add'] = function (el) {
      var prefix = el.dataset.prefix, list = document.getElementById(prefix + 'list'), rows = ocRows(list); if (!list || !rows.length) return;
      var row = rows[rows.length - 1].cloneNode(true);
      [].slice.call(row.querySelectorAll('input')).forEach(function (i) { if (i.type === 'checkbox') i.checked = false; else i.value = ''; });
      [].slice.call(row.querySelectorAll('select')).forEach(function (sel) { sel.selectedIndex = 0; });
      list.appendChild(row); ocRenumber(list, prefix);
      var first = row.querySelector('input'); if (first) first.focus();
      C.setDirty(true);
    };
    C.acts['lt-oc-remove'] = function (el) {
      var prefix = el.dataset.prefix, list = document.getElementById(prefix + 'list'), row = el.closest('.lt-oc-row'); if (!list || !row) return;
      if (ocRows(list).length > 1) row.remove();
      else [].slice.call(row.querySelectorAll('input')).forEach(function (i) { if (i.type === 'checkbox') i.checked = false; else i.value = ''; });   // keep one empty row
      ocRenumber(list, prefix); C.setDirty(true);
    };
    C.acts['lt-save-again'] = function () { var f = document.getElementById('lt-form'); if (!f) return; f.elements.again.value = '1'; if (f.requestSubmit) f.requestSubmit(); else f.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true })); };
    C.acts['lt-discard'] = function () {
      var f = document.getElementById('lt-form'); if (!f) return;
      var isNew = !(f.dataset.id);
      var touched = (DRAFT && DRAFT.files && DRAFT.files.length) || (C.formDirty && C.formDirty(f)) || (DRAFT && DRAFT.ocr && DRAFT.ocr.filled && Object.keys(DRAFT.ocr.filled).length);
      if (touched && !window.confirm(isNew ? 'Discard this ticket?' : 'Discard these changes?')) return;
      if (DRAFT && DRAFT.files) DRAFT.files.forEach(function (x) { try { URL.revokeObjectURL(x.url); } catch (e) { } });
      DRAFT = null;
      if (C.clearDraft) C.clearDraft(location.hash);
      C.setDirty(false);
      if (isNew) { C.flash('ok', 'Ticket discarded.'); C.go(listReturn()); }
      else { C.flash('ok', 'Changes discarded.'); C.render(); }
    };

    C.forms['lt-filter'] = function (f, d) {
      var view = d.view === 'month' ? 'month' : 'all';
      var year = /^\d{4}$/.test(d.year || '') ? d.year : year0();
      var month = d.month || (view === 'month' ? month0() : 'all');
      if (month !== 'all' && /^\d{2}$/.test(month)) month = year + '-' + month;
      if (month !== 'all' && /^\d{4}-\d{2}$/.test(month) && month.slice(0, 4) !== year) month = year + month.slice(4);
      C.go(qs({ view: view, year: year, month: month, unit: d.unit, driver: d.driver, customer: d.customer, status: d.status, q: d.q, rv: curRv() }));
    };
    C.forms['lt-pay-list-month'] = function (f, d) {
      var year = /^\d{4}$/.test(d.year || '') ? d.year : year0();
      var ym = d.month || month0();
      if (/^\d{2}$/.test(ym)) ym = year + '-' + ym;
      if (/^\d{4}-\d{2}$/.test(ym) && ym.slice(0, 4) !== year) ym = year + ym.slice(4);
      if (!/^\d{4}-\d{2}$/.test(ym)) ym = year + '-01';
      C.go('#/driver-pay?month=' + ym);
    };
    C.forms['lt-pay-month'] = function (f, d) {
      var base = f.getAttribute('data-base') || '#/my-pay';
      var year = /^\d{4}$/.test(d.year || '') ? d.year : year0();
      var ym = d.month || month0();
      if (/^\d{2}$/.test(ym)) ym = year + '-' + ym;
      if (/^\d{4}-\d{2}$/.test(ym) && ym.slice(0, 4) !== year) ym = year + ym.slice(4);
      if (!/^\d{4}-\d{2}$/.test(ym)) ym = month0();
      C.go(payPageHash(base, ym, f.getAttribute('data-part')));
    };
    C.forms['lt-income-year'] = function (f, d) { C.go('#/my-income' + (/^\d{4}$/.test(d.year || '') ? '?year=' + d.year : '')); };
    C.forms['lt-pay-stmt'] = function (f, d) {
      var uid = f.getAttribute('data-driver');
      if (!(C.isAdmin && C.isAdmin()) && !(me() && uid === me().id)) return;
      var part = STMT_PARTS.some(function (x) { return x[0] === d.part; }) ? d.part : 'month';
      C.go('#/driver-pay/' + uid + '/statement?month=' + encodeURIComponent(f.getAttribute('data-month') || month0()) + '&part=' + part);
    };
    document.addEventListener('change', function (e) {
      var t = e.target;
      if (!t || !t.closest) return;
      if (t.id === 'rmb-cam' || t.id === 'rmb-file') {
        RMB_FILE = (t.files && t.files[0]) || null;
        var hint = document.getElementById('rmb-file-hint');
        if (hint) hint.textContent = RMB_FILE ? ('Receipt: ' + (RMB_FILE.name || 'photo')) : 'Photo or PDF of the receipt.';
        return;
      }
      if (t.id === 'lease-year' || t.getAttribute('data-lease-year') != null) { C.go('#/lease/loads?month=all&year=' + encodeURIComponent(t.value)); return; }
      if (t.name !== 'part') return;
      var f = t.closest('#lt-pay-stmt-pick');
      if (!f) return;
      var uid = f.getAttribute('data-driver');
      if (!(C.isAdmin && C.isAdmin()) && !(me() && uid === me().id)) return;
      var part = payPartOf({ part: t.value });
      C.go(payPageHash(f.getAttribute('data-base') || ('#/driver-pay/' + uid), f.getAttribute('data-month') || month0(), part));
    });
    C.forms['driver-pay-pct'] = function (f, d) {
      var uid = f.getAttribute('data-driver');
      savePayPercent(uid, d.pay_percent).then(function () { C.flash('ok', 'Pay % saved.'); C.render(); }).catch(function (e) { C.flash('err', C.errText(e)); });
    };
    document.addEventListener('input', function (e) {
      var t = e.target;
      if (!t || !t.name || !t.closest || !t.closest('#lt-form')) return;
      if (['customer', 'from_location', 'to_location', 'volume_m3', 'axles', 'hours', 'wait_hours', 'chain_ups', 'unit_id'].indexOf(t.name) >= 0) paintDriverPay();
    });
    document.addEventListener('change', function (e) {
      var t = e.target;
      if (!t || !t.name || !t.closest || !t.closest('#lt-form')) return;
      if (['customer', 'from_location', 'to_location', 'volume_m3', 'axles', 'hours', 'wait_hours', 'chain_ups', 'unit_id'].indexOf(t.name) >= 0) paintDriverPay();
    });
    C.forms.lt = function (f, d) {
      var A = admin(), uid = me().id, id = f.dataset.id || null, old = id ? S().get('load_tickets', id) : null, again = d.again === '1';
      f.elements.again.value = '';
      if (old && !A && (old.driver_id !== uid || old.status === 'approved')) return C.toast('This ticket is locked.');
      if (!C.dt(d.ticket_date)) return C.toast('Enter the ticket date.');
      if (!d.unit_id) return C.toast('Pick the truck.');
      var vol = C.num(d.volume_m3), hours = C.num(d.hours), wait = C.num(d.wait_hours), chain = C.int(d.chain_ups) || 0;
      if (vol != null && (vol < 0 || vol > 1000)) return C.toast('Volume must be between 0 and 1000 m³.');
      if (wait != null && (wait < 0 || wait > 48)) return C.toast('Wait hours must be between 0 and 48.');
      if (chain < 0 || chain > 20) return C.toast('Chain-ups must be between 0 and 20.');
      var ov = A && d.ov_on === 'on' ? { basis: ['m3', 'hourly'].indexOf(d.ov_basis) >= 0 ? d.ov_basis : 'both', rate_m3: C.num(d.ov_rate_m3), rate_hour: C.num(d.ov_rate_hour), rate_wait: C.num(d.ov_rate_wait), chainup_charge: C.num(d.ov_chain),
        fsc_type: ['percent', 'hour', 'm3'].indexOf(d.ov_fsc_type) >= 0 ? d.ov_fsc_type : 'none', fsc_value: C.num(d.ov_fsc_value), fsc_effective: C.dt(d.ov_fsc_effective), other_charges: readCharges(f, 'oc_') } : null;
      if (ov && [ov.rate_m3, ov.rate_hour, ov.rate_wait, ov.chainup_charge, ov.fsc_value].concat(ov.other_charges.map(function (c) { return c.amount; })).some(function (x) { return x != null && (x < 0 || x > 100000); })) return C.toast('Rates must be between 0 and 100000.');
      if (hours != null && (hours < 0 || hours > 48)) return C.toast('Hours must be between 0 and 48.');
      var axles = C.int(d.axles);
      if (axles != null && (axles < 1 || axles > 20)) return C.toast('Axles must be between 1 and 20.');
      var tn = C.str(d.ticket_number), driver = A && d.driver_id ? d.driver_id : old ? old.driver_id : uid;
      var dup = tn && all().filter(function (x) { return x.id !== id && (x.ticket_number || '').toLowerCase() === tn.toLowerCase() && (x.customer || '').toLowerCase() === (C.str(d.customer) || '').toLowerCase(); })[0];
      if (dup && !window.confirm('Ticket # ' + tn + ' is already entered (' + dup.ticket_date + ', ' + unitLabel(dup.unit_id) + '). Save anyway?')) return;
      var rid = id || window.FleetSync.uuid(), keep = DRAFT ? DRAFT.keep.filter(function (p, n) { var c = f.querySelector('[data-lt-keep="' + n + '"]'); return !c || c.checked; }) : (old ? old.photo_paths || [] : []);
      var files = DRAFT ? DRAFT.files.slice() : [], paths = [];
      files.reduce(function (p, file, n) {
        return p.then(function () { var path = 'loads/' + driver + '/' + rid + '-' + Date.now().toString(36) + '-' + (n + 1) + '.jpg'; paths.push(path); return S().putFile(path, file.blob); });
      }, Promise.resolve()).then(function () {
        var row = Object.assign({}, old || {}, {
          id: rid, driver_id: driver, driver_name: driverLabel(driver) || (C.DB.users.filter(function (u) { return u.id === driver; })[0] || {}).name || '', ticket_date: d.ticket_date, ticket_number: tn, unit_id: d.unit_id || null, trailer_id: d.trailer_id || null, axles: axles,
          customer: C.str(d.customer), po_afe: C.str(d.po_afe), from_location: C.str(d.from_location), to_location: C.str(d.to_location), product: C.str(d.product),
          volume_m3: vol, loads: old && old.loads != null ? old.loads : 1, wait_hours: wait, chain_ups: chain, start_time: old && old.start_time ? old.start_time : null, end_time: old && old.end_time ? old.end_time : null, hours: hours, notes: C.str(d.notes),
          photo_paths: keep.concat(paths), deleted: false
        });
        if (!old) { row.status = 'submitted'; row.created_by = uid; }
        return S().save('load_tickets', row).then(function () {
          if (!A) return;
          var cur = S().get('load_ticket_rates', rid);
          if (ov) return S().save('load_ticket_rates', Object.assign({}, cur || {}, ov, { id: rid, source: 'override', lane_id: null, lane_from: null, lane_to: null, axles: axles, deleted: false }));
          var want = d.lt_lane || 'auto', lane = (want && want !== 'auto') ? S().get('lane_rates', want) : null;
          if (lane) {
            var m = mergeLane(customerRow(row.customer, row.ticket_date) || defaultRow(), lane, 'lane');
            return S().save('load_ticket_rates', Object.assign({}, cur || {}, {
              id: rid, source: row.status === 'approved' ? 'approved' : 'override', basis: m.basis,
              rate_m3: m.rate_m3, rate_hour: m.rate_hour, rate_wait: m.rate_wait, chainup_charge: m.chainup_charge,
              fsc_type: m.fsc_type || 'none', fsc_value: m.fsc_value, fsc_effective: m.fsc_effective, other_charges: normCharges(m.other_charges),
              lane_id: lane.id, lane_from: lane.from_location || '', lane_to: lane.to_location || '', axles: axles, created_by: cur ? cur.created_by : uid, deleted: false
            }));
          }
          if (cur && (cur.source === 'override' || cur.source === 'lane')) return S().remove('load_ticket_rates', rid).then(function () { if (row.status === 'approved') return snapshot(row); });
        }).then(function () { return row; });
      }).then(function (row) {
        DRAFT = null;
        C.flash('ok', 'Ticket saved' + (row.ticket_number ? ' (# ' + row.ticket_number + ')' : '') + '.');
        C.go(again ? '#/load/new?copy=' + row.id : listReturn(row));
      }).catch(function (e) { C.toast('Could not save: ' + (e && e.message || e)); });
    };
    // when a ticket is approved, copy the rates it is charged at onto it (later rate changes then leave it alone)
    function snapshot(t) {
      var cur = S().get('load_ticket_rates', t.id);
      if (cur && cur.source === 'override' && !cur.lane_id) return Promise.resolve();
      var r = ratesFor(t) || liveRates(t) || { basis: 'both' };
      var lane = r.lane || null;
      return S().save('load_ticket_rates', {
        id: t.id, source: 'approved', basis: r.basis, rate_m3: r.rate_m3 == null ? null : r.rate_m3, rate_hour: r.rate_hour == null ? null : r.rate_hour,
        rate_wait: r.rate_wait == null ? null : r.rate_wait, chainup_charge: r.chainup_charge == null ? null : r.chainup_charge,
        fsc_type: r.fsc_type || 'none', fsc_value: r.fsc_value == null ? null : r.fsc_value, fsc_effective: r.fsc_effective || null, other_charges: normCharges(r.other_charges),
        lane_id: lane ? lane.id : (r.lane_id || null), lane_from: lane ? (lane.from_location || '') : (r.lane_from != null ? r.lane_from : null),
        lane_to: lane ? (lane.to_location || '') : (r.lane_to != null ? r.lane_to : null),
        axles: ticketAxles(t),
        created_by: (cur && cur.created_by) || me().id, deleted: false
      });
    }
    function setStatus(ids, st) {
      var stamp = new Date().toISOString();
      return ids.reduce(function (p, id) {
        return p.then(function () {
          var t = S().get('load_tickets', id); if (!t) return;
          var nt = Object.assign({}, t, { status: st, approved_by: st === 'approved' ? me().id : null, approved_at: st === 'approved' ? stamp : null });
          return S().save('load_tickets', nt).then(function () {
            if (st === 'approved') return snapshot(nt);
            var cur = S().get('load_ticket_rates', id); if (cur && cur.source === 'approved') return S().remove('load_ticket_rates', id);
          });
        });
      }, Promise.resolve());
    }
    C.acts['lt-approve'] = function (el) {
      if (!admin()) return;
      var t = S().get('load_tickets', el.dataset.id); if (!t) return;
      if (!canApprove(t)) { SKIP = null; C.flash('err', 'This ticket can\'t be approved until a rate is set' + ((t.customer || '').trim() ? ' for ' + t.customer.trim() : '') + '.'); C.render(); return; }
      setStatus([t.id], 'approved').then(function () { SKIP = null; C.flash('ok', 'Ticket approved.'); C.render(); });
    };
    C.acts['lt-unapprove'] = function (el) { if (!admin()) return; setStatus([el.dataset.id], 'submitted').then(function () { SKIP = null; C.flash('ok', 'Ticket set back to submitted.'); C.render(); }); };
    C.acts['lt-approve-all'] = function () {
      if (!admin()) return;
      var shown = applyFilter(readFilter(C.parseHash().q)).filter(function (t) { return t.status !== 'approved'; });
      var yes = [], no = [];
      shown.forEach(function (t) { (canApprove(t) ? yes : no).push(t); });
      if (!shown.length) return;
      if (!yes.length) { SKIP = { approved: 0, skipped: no.map(skipNote) }; C.flash('err', 'None of these tickets can be approved until a rate is set.'); C.render(); return; }
      var msg = no.length
        ? 'Approve ' + yes.length + ' of ' + shown.length + '? ' + no.length + ' ticket' + (no.length === 1 ? ' has' : 's have') + ' no rate and will be skipped.'
        : 'Approve ' + yes.length + ' ticket' + (yes.length === 1 ? '' : 's') + '? Drivers can no longer change approved tickets.';
      if (!window.confirm(msg)) return;
      setStatus(yes.map(function (t) { return t.id; }), 'approved').then(function () {
        SKIP = no.length ? { approved: yes.length, skipped: no.map(skipNote) } : null;
        C.flash('ok', yes.length + ' ticket' + (yes.length === 1 ? '' : 's') + ' approved.' + (no.length ? ' ' + no.length + ' skipped (no rate).' : ''));
        C.render();
      });
    };
    C.acts['lt-delete'] = function (el) {
      var t = S().get('load_tickets', el.dataset.id); if (!t) return;
      if (!admin() && (t.driver_id !== me().id || t.status === 'approved')) return C.toast('This ticket is locked.');
      var label = (t.ticket_number ? 'ticket #' + t.ticket_number : 'this ticket') + (t.ticket_date ? ' (' + t.ticket_date + ')' : '');
      if (!window.confirm('Delete ' + label + '? This cannot be undone.')) return;
      var files = (t.photo_paths || []).slice();
      S().remove('load_tickets', t.id).then(function () { return S().remove('load_ticket_rates', t.id).catch(function () { }); }).then(function () {
        return (S().removeFiles ? S().removeFiles(files) : Promise.resolve());
      }).then(function () { DRAFT = null; C.flash('ok', 'Ticket deleted.'); C.go(listReturn(t)); });
    };

    // ---------- customer rates (admin) ----------
    function rateLine(r) {
      var x = function (v) { return v == null ? '<span class="muted">—</span>' : money(v); };
      var fsc = fscLabel(r) || '—', oc = normCharges(r.other_charges), unk = r.confidence === 'unknown';
      return '<td>' + (r.is_default ? '<b>Default</b> <span class="muted">(customers without their own rate)</span>' : '<b>' + esc(r.customer) + '</b>') + (unk ? ' <span class="badge b-window2">Unknown / manual</span>' : '') + (r.source ? '<div class="muted">' + esc(r.source) + (r.effective_date ? ' · ' + esc(r.effective_date) : '') + '</div>' : '') + '</td><td>' + esc(BASIS_SHORT[r.basis] || r.basis) + '</td><td class="num">' + x(r.rate_m3) + '</td><td class="num">' + x(r.rate_hour) + '</td><td class="num">' + x(r.rate_wait) + '</td><td class="num">' + x(r.chainup_charge) + '</td><td>' + esc(fsc) + '</td><td>' + (oc.length ? oc.map(function (c) { return esc(c.name) + ' ' + money(c.amount) + ' ' + (OC_SHORT[c.unit] || c.unit) + (c.auto ? ' (auto)' : ''); }).join('<br>') : '—') + '</td>';
    }
    var IMPORT = null;
    function pageRates() {
      if (!admin()) return C.go('#/loads');
      var seenCust = {}, rows = S().list('customer_rates').filter(function (r) { return !r.is_default; }).sort(function (a, b) { return String(a.customer).localeCompare(String(b.customer)); })
        .filter(function (r) { var k = custKey(r.customer); if (customerVersions(r.customer).length < 2) return true; if (seenCust[k]) return false; seenCust[k] = 1; return true; })
        .map(function (r) { return customerVersions(r.customer).length < 2 ? r : customerRow(r.customer); }), def = defaultRow();
      var missing = distinct('customer').filter(function (c) { return !customerRow(c); });
      var preview = '', lanePreview = '';
      if (IMPORT) {
        preview = '<div class="card table-wrap" id="lr-import"><div class="card-h"><b>Import preview</b> <span class="muted">' + esc(IMPORT.file || 'CSV') + (IMPORT.errors.length ? ' · ' + IMPORT.errors.length + ' row' + (IMPORT.errors.length === 1 ? '' : 's') + ' skipped' : '') + '</span></div>' +
          (IMPORT.errors.length ? '<p class="muted" id="lr-import-errors">' + IMPORT.errors.map(esc).join('<br>') + '</p>' : '') +
          '<table class="tbl"><thead><tr><th></th><th>Customer</th><th>Billing</th><th>Rates</th><th>FSC</th><th>Other charges</th><th>Effective</th><th>Source</th><th>Confidence</th></tr></thead><tbody>' +
          IMPORT.rows.map(function (r) {
            var rates = [['m³', r.rate_m3], ['hour', r.rate_hour], ['wait', r.rate_wait], ['chain-up', r.chainup_charge]].filter(function (x) { return x[1] != null; }).map(function (x) { return money(x[1]) + ' / ' + x[0]; }).join(', ') || '—';
            return '<tr><td>' + (r.action === 'update' ? '<span class="badge b-window2">Update</span>' : '<span class="badge b-ok">New</span>') + '</td><td>' + (r.is_default ? '<b>Default</b>' : esc(r.customer)) + '</td><td>' + esc(BASIS_SHORT[r.basis] || r.basis) + '</td><td>' + esc(rates) + '</td><td>' + esc(fscLabel(r) || '—') + '</td><td>' + (r.other_charges.length ? r.other_charges.map(function (c) { return esc(c.name) + ' ' + money(c.amount) + ' ' + (OC_SHORT[c.unit] || ''); }).join('<br>') : '—') + '</td><td>' + esc(r.effective_date || '') + '</td><td>' + esc(r.source || '') + '</td><td>' + (r.confidence === 'unknown' ? 'Unknown / manual' : 'Known') + '</td></tr>';
          }).join('') + '</tbody></table>' +
          '<div class="actions"><button type="button" class="btn" data-act="lt-import-save" id="lr-import-save">' + icon('check') + ' Save ' + IMPORT.rows.length + ' rate' + (IMPORT.rows.length === 1 ? '' : 's') + '</button><button type="button" class="btn sec" data-act="lt-import-cancel" id="lr-import-cancel">Cancel</button></div></div>';
      }
      if (IMPORT && IMPORT.kind === 'lane') {
        preview = '';
        lanePreview = '<div class="card table-wrap" id="lr-lane-import"><div class="card-h"><b>Lane import preview</b> <span class="muted">' + esc(IMPORT.file || 'CSV') + (IMPORT.errors.length ? ' · ' + IMPORT.errors.length + ' row' + (IMPORT.errors.length === 1 ? '' : 's') + ' skipped' : '') + '</span></div>' +
          (IMPORT.errors.length ? '<p class="muted" id="lr-lane-import-errors">' + IMPORT.errors.map(esc).join('<br>') + '</p>' : '') +
          '<table class="tbl"><thead><tr><th></th><th>Customer</th><th>From</th><th>To</th><th>Billing</th><th>Rates</th><th>FSC</th><th>Effective</th><th>Source</th><th>Confidence</th></tr></thead><tbody>' +
          IMPORT.rows.map(function (r) {
            var rates = [['m³', r.rate_m3], ['hour', r.rate_hour]].filter(function (x) { return x[1] != null; }).map(function (x) { return money(x[1]) + ' / ' + x[0]; }).join(', ') || '—';
            return '<tr><td>' + (r.action === 'update' ? '<span class="badge b-window2">Update</span>' : '<span class="badge b-ok">New</span>') + '</td><td>' + esc(r.customer) + '</td><td>' + esc(r.from_location || '(any)') + '</td><td>' + esc(r.to_location || '(any)') + '</td><td>' + esc(BASIS_SHORT[r.basis] || r.basis) + '</td><td>' + esc(rates) + '</td><td>' + esc(fscLabel(r) || '—') + '</td><td>' + esc(r.effective_date || '') + '</td><td>' + esc(r.source || '') + '</td><td>' + (r.confidence === 'unknown' ? 'Unknown / manual' : 'Known') + '</td></tr>';
          }).join('') + '</tbody></table>' +
          '<div class="actions"><button type="button" class="btn" data-act="lt-lane-import-save" id="lr-lane-import-save">' + icon('check') + ' Save ' + IMPORT.rows.length + ' lane' + (IMPORT.rows.length === 1 ? '' : 's') + '</button><button type="button" class="btn sec" data-act="lt-import-cancel" id="lr-lane-import-cancel">Cancel</button></div></div>';
      }
      function axleRowsHtml(cust) {
        var list = axleRows(cust);
        var add = '<tr class="lt-lane-row"><td colspan="8" style="padding-left:1.4rem"><a href="#/load-axle/new?customer=' + encodeURIComponent(cust) + '">+ Add axle rate</a></td><td></td></tr>';
        if (!list.length) return add;
        return list.map(function (l) {
          var x = function (v) { return v == null ? '<span class="muted">—</span>' : money(v); };
          return '<tr class="lt-lane-row" data-la="' + l.id + '"><td style="padding-left:1.4rem"><span class="muted">Axles</span> <b>' + esc(l.axles + ' axles') + '</b>' + (l.confidence === 'unknown' ? ' <span class="badge b-window2">Unknown / manual</span>' : '') + (l.source ? '<div class="muted">' + esc(l.source) + '</div>' : '') + '</td><td>' + esc(BASIS_SHORT[l.basis] || l.basis) + '</td><td class="num">' + x(l.rate_m3) + '</td><td class="num">' + x(l.rate_hour) + '</td><td class="num muted">card</td><td class="num muted">card</td><td>' + esc(l.fsc_type ? (fscLabel(l) || '—') : 'card') + '</td><td class="muted">—</td><td><a href="#/load-axle/' + l.id + '">Edit</a></td></tr>';
        }).join('') + add;
      }
      function laneRows(cust) {
        var list = lanesFor(cust);
        var add = '<tr class="lt-lane-row"><td colspan="8" style="padding-left:1.4rem"><a href="#/load-lane/new?customer=' + encodeURIComponent(cust) + '">+ Add lane</a></td><td></td></tr>';
        if (!list.length) return '<tr class="lt-lane-row" data-ll="none"><td colspan="8" class="muted" style="padding-left:1.4rem">No lanes — this card applies to every from/to. <a href="#/load-lane/new?customer=' + encodeURIComponent(cust) + '">Add a lane</a></td><td></td></tr>' + axleRowsHtml(cust);
        return list.map(function (l) {
          var x = function (v) { return v == null ? '<span class="muted">—</span>' : money(v); };
          return '<tr class="lt-lane-row" data-ll="' + l.id + '"><td style="padding-left:1.4rem"><span class="muted">Lane</span> <b>' + esc(laneLabel(l)) + '</b>' + (l.confidence === 'unknown' ? ' <span class="badge b-window2">Unknown / manual</span>' : '') + (l.source ? '<div class="muted">' + esc(l.source) + (l.effective_date ? ' · ' + esc(l.effective_date) : '') + '</div>' : '') + '</td><td>' + esc(BASIS_SHORT[l.basis] || l.basis) + '</td><td class="num">' + x(l.rate_m3) + '</td><td class="num">' + x(l.rate_hour) + '</td><td class="num muted">card</td><td class="num muted">card</td><td>' + esc(l.fsc_type ? (fscLabel(l) || '—') : 'card') + '</td><td class="muted">—</td><td><a href="#/load-lane/' + l.id + '">Edit</a></td></tr>';
        }).join('') + add + axleRowsHtml(cust);
      }
      C.layout('Load ticket rates', '<div class="page-head"><div><div class="eyebrow"><a href="#/loads">Load tickets</a></div><h1>Rates</h1></div><div class="actions"><a class="btn" href="#/load-rate/new" id="lr-new">' + icon('plus') + ' Add customer rate</a>' +
        '<label class="btn sec" id="lr-import-btn">' + icon('upload') + ' Import CSV<input type="file" accept=".csv,text/csv" data-lt-csv hidden></label>' +
        '<label class="btn sec" id="lr-lane-import-btn">' + icon('upload') + ' Import lanes CSV<input type="file" accept=".csv,text/csv" data-lt-lane-csv hidden></label></div></div>' + preview + lanePreview +
        '<div class="card table-wrap"><table class="tbl" id="lr-table"><thead><tr><th>Customer</th><th>Billing</th><th class="num">$ / m³</th><th class="num">$ / hour</th><th class="num">$ / wait hour</th><th class="num">$ / chain-up</th><th>FSC</th><th>Other charges</th><th></th></tr></thead><tbody>' +
        (def ? '<tr data-lr="default">' + rateLine(def) + '<td><a href="#/load-rate/default">Edit</a></td></tr>' : '<tr data-lr="default"><td><b>Default</b> <span class="muted">(customers without their own rate)</span></td><td colspan="7" class="muted">Not set</td><td><a href="#/load-rate/default">Set</a></td></tr>') +
        rows.map(function (r) { var nv = customerVersions(r.customer).length; return '<tr data-lr="' + r.id + '">' + rateLine(r) + '<td><a href="#/load-rate/' + r.id + '">Edit</a><div><a href="#/load-rate/' + r.id + '/history" class="lr-hist-link" data-hist="' + r.id + '">' + (nv > 1 ? 'History (' + nv + ')' : 'History') + '</a></div></td></tr>' + laneRows(r.customer); }).join('') + '</tbody></table></div>' +
        (missing.length ? '<h2>Customers on tickets without their own rate</h2><div class="card" id="lr-missing"><div class="chips">' + missing.map(function (c) { return '<a class="chip" href="#/load-rate/new?customer=' + encodeURIComponent(c) + '">' + esc(c) + ' <span class="muted">+ add rate</span></a>'; }).join('') + '</div><p class="muted">These use the default rate' + (def ? '' : ' (not set, so they are not charged)') + '.</p></div>' : '') +
        '<div class="card"><b>How billing works</b><ul class="muted" style="margin:.4rem 0 0 1rem"><li>A ticket uses a matching <b>lane</b> (customer + from/to, and axle count when the lane has one), else a <b>per-axle</b> customer rate, else the customer card (name matched ignoring capitals and spaces), else the Default row. Lane billing and per-axle rates override the card\'s $/m³ and $/hour. An axle row can override FSC. Lanes have no FSC of their own; every lane uses the client\'s dated FSC. Wait, chain-up and other charges always come from the customer card. Wait is $150/hour for every customer.</li>' +
        '<li>Matching prefers: lane + axles, then lane for any axles, then customer + axles, then the customer card, then Default. An exact from/to match beats a one-sided (one end blank) match.</li>' +
        '<li><b>Billing</b> decides the main charge: <i>Volume only</i> = m³ × $/m³; <i>Hourly only</i> = hours × $/hour; <i>Both</i> = both lines (only use it if you really bill both).</li>' +
        '<li>Wait hours × $/wait hour and chain-ups × $/chain-up are always added when those rates are filled in. Wait hours are separate from hours. A blank rate is not charged.</li>' +
        '<li><b>Fuel surcharge</b> as a percent is taken on volume $, hourly $ and wait — never on chain-ups. It can also be a $ per hour or $ per m³. It has its own effective date so you can update it when fuel changes, and it is added to the ticket total. Drivers never see FSC.</li>' +
        '<li><b>Other charges</b> (disposal, pad, etc.) can auto-apply from the customer card, or be added by hand on one ticket. Units: flat, per ticket, per m³, or per hour.</li>' +
        '<li><b>Rate history</b>: a customer can have dated cards (<i>History → Add dated rate</i>). Each load is priced with the card in effect on its ticket date — the latest card whose effective date is on or before that day. The Rates table shows the card in effect today. Approved loads keep the rates locked when they were approved.</li>' +
        '<li>A ticket cannot be approved until a main charge rate is set. When you approve a ticket its rates, FSC and other charges are locked onto it, so later rate changes only affect tickets not yet approved.</li>' +
        '<li>Whether an employee can see rates is a switch per person (<b>Users → Edit → Can see rates</b>). It is on by default, so a driver sees the lane rates and their pay breakdown on their phone until you turn it off; when it is off the database sends them no rates at all and their phone drops the ones it had. An <b>Hourly</b> employee is paid hours × their hourly wage, not a % of these rates.</li></ul></div>');
    }
    function pageRateForm(q, id) {
      if (!admin()) return C.go('#/loads');
      var isDef = id === 'default', r = isDef ? defaultRow() : id === 'new' ? null : S().get('customer_rates', id);
      if (id !== 'new' && !isDef && !r) return C.layout('Rates', '<h1>Rates</h1><div class="card muted">That rate is not on this device. <a href="#/load-rates">Back to rates</a></div>');
      var from = id === 'new' && q.from ? S().get('customer_rates', q.from) : null, isVer = !!(from && !from.is_default);
      if (isVer) {
        var ver = customerRow(from.customer) || from;
        r = Object.assign({}, ver, { id: null, effective_date: q.date || '', source: '', notes: '' });
      }
      var hist = !isDef && r && r.customer ? customerVersions(r.customer) : [];
      r = r || { customer: id === 'new' ? q.customer || '' : '', basis: 'both', rate_wait: WAIT_ALL, fsc_type: 'none', other_charges: [], confidence: q.confidence || 'unknown' };
      var nf = function (l, n, x, hint) { return C.field(l, n, x == null ? '' : x, { type: 'number', step: '0.01', hint: hint, extra: 'min="0" max="100000" inputmode="decimal"' }); };
      var histTo = isVer ? '#/load-rate/' + from.id + '/history' : '';
      C.layout(isDef ? 'Default rate' : isVer ? 'New dated rate for ' + r.customer : r.id ? 'Rate for ' + r.customer : 'New customer rate',
        '<div class="page-head"><div><div class="eyebrow"><a href="#/load-rates">Rates</a>' + (isVer || (r.id && hist.length > 1) ? ' · <a href="#/load-rate/' + (isVer ? from.id : r.id) + '/history">' + esc(r.customer) + ' history</a>' : '') + '</div><h1>' + (isDef ? 'Default rate' : isVer ? 'New dated rate · ' + esc(r.customer) : r.id ? esc(r.customer) : 'New customer rate') + '</h1></div></div>' +
        (isVer ? '<div class="flash warn" id="lr-ver-note">Copied from the card in effect today. Set the date these rates start and change what is different. Loads dated on or after that day use this card; earlier loads keep the earlier card. Approved loads are not changed.</div>' : '') +
        (!isVer && r.id && hist.length > 1 ? '<div class="flash warn" id="lr-ver-note">This is the ' + esc(r.customer) + ' card ' + (r.effective_date ? 'from ' + esc(r.effective_date) : 'with no start date (from the start)') + ' — one of ' + hist.length + ' dated cards. <a href="#/load-rate/' + r.id + '/history">See the history</a>.</div>' : '') +
        '<form data-form="lt-rate" data-id="' + (isDef ? DEFAULT_ID : r.id || '') + '" data-default="' + (isDef ? '1' : '') + '" data-version="' + (isVer ? '1' : '') + '" data-back="' + histTo + '" class="card" id="lr-form"><div class="grid">' +
        (isDef ? '' : isVer ? '<input type="hidden" name="customer" value="' + esc(r.customer) + '">' : C.field('Customer *', 'customer', r.customer || '', { required: true, placeholder: 'as written on the tickets', extra: 'list="lr-customers" autocomplete="off"' })) +
        C.select('Billing', 'basis', BASIS, r.basis) + nf('$ per m³', 'rate_m3', r.rate_m3) + nf('$ per hour', 'rate_hour', r.rate_hour) + nf('$ per wait hour', 'rate_wait', r.rate_wait) + nf('$ per chain-up', 'chainup_charge', r.chainup_charge, 'flat, each') +
        C.select('Fuel surcharge', 'fsc_type', FSC_TYPES, r.fsc_type || 'none') + nf('FSC value', 'fsc_value', r.fsc_value) + C.field('FSC effective date', 'fsc_effective', r.fsc_effective || '', { type: 'date' }) +
        C.field(isVer ? 'Rates effective date *' : 'Rates effective date', 'effective_date', r.effective_date || '', isVer ? { type: 'date', required: true } : { type: 'date' }) + C.field('Source', 'source', r.source || '', { placeholder: 'rate sheet, email, entered by hand…' }) +
        C.select('Confidence', 'confidence', [['known', 'Known — from a rate sheet'], ['unknown', 'Unknown / manual — entered by hand']], r.confidence || 'known') + '</div>' +
        '<label>Other charges</label><p class="muted" style="margin:.2rem 0 .4rem">Tick Auto to put the charge on every ticket for this customer. Leave it off for charges you will add only when they come up.</p>' + chargesEditor(r.other_charges, 'rc_') +
        C.field('Notes', 'notes', r.notes || '', { type: 'textarea' }) + datalist('lr-customers', distinct('customer')) +
        '<p class="muted">Leave a rate blank to not charge that line. Changes apply to tickets that are not approved yet. Update the fuel surcharge when fuel prices change — it has its own effective date.</p>' +
        '<div class="actions"><button class="btn" id="lr-save">' + icon('check') + (isVer ? ' Save dated rate' : ' Save rate') + '</button>' + (r.id && !isDef ? '<button type="button" class="btn sec danger" data-act="lt-rate-delete" data-id="' + r.id + '" id="lr-delete">Delete</button>' : '') + '</div></form>');
    }
    C.forms['lt-rate'] = function (f, d) {
      if (!admin()) return;
      var isDef = f.dataset['default'] === '1', id = f.dataset.id || null, name = isDef ? null : C.str(d.customer);
      if (!isDef && !name) return C.toast('Enter the customer name.');
      var isVer = f.dataset.version === '1', eff = C.dt(d.effective_date), self = id ? S().get('customer_rates', id) : null;
      if (isVer && !eff) return C.toast('Enter the date these rates start.');
      if (!isDef && (isVer || (self && customerVersions(self.customer).length > 1 && rateCustKey(self.customer) === rateCustKey(name)))) {
        var same = customerVersions(name).filter(function (v) { return v.id !== id && effOf(v) === (eff || ''); })[0];
        if (same) return C.toast('There is already a ' + same.customer + ' rate starting ' + (eff || '(no date)') + '. Edit that one instead.');
      } else {
        var clash = !isDef && customerRow(name); if (clash && clash.id !== id) return C.toast('There is already a rate for ' + clash.customer + '.');
      }
      var m = { rate_m3: C.num(d.rate_m3), rate_hour: C.num(d.rate_hour), rate_wait: C.num(d.rate_wait), chainup_charge: C.num(d.chainup_charge), fsc_value: C.num(d.fsc_value), other_charges: readCharges(f, 'rc_') };
      if ([m.rate_m3, m.rate_hour, m.rate_wait, m.chainup_charge, m.fsc_value].concat(m.other_charges.map(function (c) { return c.amount; })).some(function (x) { return x != null && (x < 0 || x > 100000); })) return C.toast('Rates must be between 0 and 100000.');
      if (isDef && m.rate_m3 != null) return C.toast('There is no default per-m³ rate. Add a lane or a customer rate instead.');
      var old = id ? S().get('customer_rates', id) : null;
      S().save('customer_rates', Object.assign({}, old || {}, m, { id: id || window.FleetSync.uuid(), customer: name, is_default: isDef, basis: ['m3', 'hourly'].indexOf(d.basis) >= 0 ? d.basis : 'both',
        fsc_type: ['percent', 'hour', 'm3'].indexOf(d.fsc_type) >= 0 ? d.fsc_type : 'none', fsc_effective: C.dt(d.fsc_effective), effective_date: C.dt(d.effective_date), source: C.str(d.source), confidence: d.confidence === 'unknown' ? 'unknown' : 'known', notes: C.str(d.notes), created_by: old ? old.created_by : me().id, deleted: false }))
        .then(function () { C.flash('ok', isVer ? 'Dated rate saved.' : 'Rate saved.'); C.go(f.dataset.back || '#/load-rates'); }).catch(function (e) { C.toast('Could not save: ' + (e && e.message || e)); });
    };
    // Rate history for one customer: every dated card, newest first, which one is in effect today,
    // and how many loads not yet approved each one prices. Add a dated card (copied from today's), edit, or delete one that is not in effect today.
    function prevDay(ymd) { var d = new Date(ymd + 'T12:00:00'); d.setDate(d.getDate() - 1); return d.getFullYear() + '-' + C.pad(d.getMonth() + 1) + '-' + C.pad(d.getDate()); }
    function pageRateHistory(id) {
      if (!admin()) return C.go('#/loads');
      var r = S().get('customer_rates', id);
      if (!r || r.is_default) return C.layout('Rates', '<h1>Rate history</h1><div class="card muted">That rate is not on this device. <a href="#/load-rates">Back to rates</a></div>');
      var list = customerVersions(r.customer), now = customerRow(r.customer), key = rateCustKey(r.customer), today = C.today();
      var open = all().filter(function (t) { return !t.deleted && t.status !== 'approved' && rateCustKey(t.customer) === key; });
      var x = function (v) { return v == null ? '<span class="muted">—</span>' : money(v); };
      var rowsHtml = list.slice().reverse().map(function (v) {
        var j = list.indexOf(v), nextEff = list[j + 1] ? effOf(list[j + 1]) : '';
        var state = v === now ? '<span class="badge b-ok">In effect now</span>' : (effOf(v) > today ? '<span class="badge b-window2">Starts later</span>' : '<span class="badge">Earlier</span>');
        var n = open.filter(function (t) { return customerRow(t.customer, t.ticket_date) === v; }).length;
        var span = (effOf(v) ? esc(effOf(v)) : 'From the start') + (nextEff ? ' <span class="muted">to ' + esc(prevDay(nextEff)) + '</span>' : ' <span class="muted">onward</span>');
        return '<tr data-ver="' + v.id + '" data-eff="' + esc(effOf(v)) + '"><td><b>' + span + '</b><div>' + state + '</div>' + (v.source ? '<div class="muted">' + esc(v.source) + '</div>' : '') + '</td><td>' + esc(BASIS_SHORT[v.basis] || v.basis) + '</td><td class="num">' + x(v.rate_m3) + '</td><td class="num">' + x(v.rate_hour) + '</td><td class="num">' + x(v.rate_wait) + '</td><td class="num">' + x(v.chainup_charge) + '</td><td>' + esc(fscLabel(v) || '—') + '</td><td class="num">' + n + '</td><td><a href="#/load-rate/' + v.id + '">Edit</a>' +
          (v !== now && list.length > 1 ? '<div><a href="#" data-act="lt-ver-delete" data-id="' + v.id + '" class="danger">Delete</a></div>' : '') + '</td></tr>';
      }).join('');
      C.layout('Rate history · ' + r.customer, '<div class="page-head"><div><div class="eyebrow"><a href="#/load-rates">Rates</a></div><h1>' + esc(r.customer) + ' · rate history</h1></div><div class="actions"><a class="btn" href="#/load-rate/new?from=' + r.id + '" id="lr-ver-add">' + icon('plus') + ' Add dated rate</a></div></div>' +
        '<div class="card table-wrap"><table class="tbl" id="lr-hist"><thead><tr><th>Effective</th><th>Billing</th><th class="num">$ / m³</th><th class="num">$ / hour</th><th class="num">$ / wait hour</th><th class="num">$ / chain-up</th><th>FSC</th><th class="num">Open loads</th><th></th></tr></thead><tbody>' + rowsHtml + '</tbody></table></div>' +
        '<div class="card"><b>How dated rates work</b><ul class="muted" style="margin:.4rem 0 0 1rem"><li>Each load uses the card in effect on its ticket date. A load dated before the first card uses the first card.</li><li><b>Open loads</b> = loads not approved yet that this card prices today. Approved loads keep the rates locked when they were approved, so adding or changing a dated card never changes them.</li><li>A lane is used only when its start date is blank or on or before the ticket date. Lanes still override $/m³ and $/hour. Per-axle rates are not dated. Wait, chain-up, FSC and other charges come from the dated card. Lanes have no FSC of their own.</li></ul></div>');
    }
    C.acts['lt-ver-delete'] = function (el) {
      if (!admin()) return;
      var row = S().get('customer_rates', el.dataset.id); if (!row) return;
      var list = customerVersions(row.customer);
      if (list.length < 2 || customerRow(row.customer) === row) return C.toast('The card in effect today cannot be deleted here.');
      var keep = list.filter(function (v) { return v !== row; })[0];
      if (!window.confirm('Delete the ' + row.customer + ' rate ' + (row.effective_date ? 'starting ' + row.effective_date : 'with no start date') + '? Loads not approved yet in that period will use the card before it (or the first card).')) return;
      S().remove('customer_rates', row.id).then(function () { C.flash('ok', 'Dated rate deleted.'); C.go('#/load-rate/' + keep.id + '/history'); });
    };
    C.acts['lt-rate-delete'] = function (el) {
      if (!admin()) return;
      var row = S().get('customer_rates', el.dataset.id); if (!row) return;
      var others = row.is_default ? 0 : customerVersions(row.customer).length - 1;
      if (!window.confirm(others > 0 ? 'Delete the ' + row.customer + ' rate ' + (row.effective_date ? 'starting ' + row.effective_date : 'with no start date') + '? ' + row.customer + ' has ' + others + ' other dated rate' + (others === 1 ? '' : 's') + '; loads not approved yet will use those.'
        : 'Delete the rate for ' + (row.is_default ? 'Default' : (row.customer || 'this customer')) + '? Tickets that are not approved yet will use the default rate.')) return;
      S().remove('customer_rates', el.dataset.id).then(function () { C.flash('ok', 'Rate deleted.'); C.go('#/load-rates'); });
    };

    function locFields(r) {
      return C.field('From (LSD / site)', 'from_location', r.from_location || '', { placeholder: 'blank = any origin', extra: 'list="lr-from" autocomplete="off"' }) +
        C.field('To (facility / LSD)', 'to_location', r.to_location || '', { placeholder: 'blank = any destination', extra: 'list="lr-to" autocomplete="off"' });
    }
    function sameLane(a, b) {
      return custKey(a.customer) === custKey(b.customer) && locKey(a.from_location) === locKey(b.from_location) && locKey(a.to_location) === locKey(b.to_location) && (+a.axles || 0) === (+b.axles || 0);
    }
    function pageLaneForm(q, id) {
      if (!admin()) return C.go('#/loads');
      var r = id === 'new' ? null : S().get('lane_rates', id);
      if (id !== 'new' && !r) return C.layout('Lane', '<h1>Lane</h1><div class="card muted">That lane is not on this device. <a href="#/load-rates">Back to rates</a></div>');
      r = r || { customer: q.customer || '', basis: 'm3', fsc_type: '', confidence: 'known' };
      var nf = function (l, n, x, hint) { return C.field(l, n, x == null ? '' : x, { type: 'number', step: '0.01', hint: hint, extra: 'min="0" max="100000" inputmode="decimal"' }); };
      var axOpts = [['', 'Any axles']].concat(axleOptions().map(function (n) { return [String(n), n + ' axles']; }));
      if (r.axles != null && !axOpts.some(function (o) { return o[0] === String(r.axles); })) axOpts.push([String(r.axles), r.axles + ' axles']);
      C.layout(r.id ? 'Lane' : 'New lane',
        '<div class="page-head"><div><div class="eyebrow"><a href="#/load-rates">Rates</a></div><h1>' + (r.id ? esc(laneLabel(r) || 'Lane') : 'New lane') + '</h1></div></div>' +
        '<form data-form="lt-lane" data-id="' + (r.id || '') + '" class="card" id="ll-form"><div class="grid">' +
        C.field('Customer *', 'customer', r.customer || '', { required: true, placeholder: 'as written on the tickets', extra: 'list="lr-customers" autocomplete="off"' }) +
        locFields(r) + C.select('Axles', 'axles', axOpts, r.axles == null ? '' : String(r.axles)) +
        C.select('Billing', 'basis', BASIS, r.basis) + nf('$ per m³', 'rate_m3', r.rate_m3) + nf('$ per hour', 'rate_hour', r.rate_hour) +
        C.select('Fuel surcharge', 'fsc_type', [['', 'Use customer card']].concat(FSC_TYPES), r.fsc_type || '') + nf('FSC value', 'fsc_value', r.fsc_value) + C.field('FSC effective date', 'fsc_effective', r.fsc_effective || '', { type: 'date' }) +
        C.field('Rates effective date', 'effective_date', r.effective_date || '', { type: 'date' }) + C.field('Source', 'source', r.source || '', { placeholder: 'owner, rate sheet, entered by hand…' }) +
        C.select('Confidence', 'confidence', [['known', 'Known — from a rate sheet'], ['unknown', 'Unknown / manual — entered by hand']], r.confidence || 'known') + '</div>' +
        C.field('Notes', 'notes', r.notes || '', { type: 'textarea' }) + datalist('lr-customers', distinct('customer')) + datalist('lr-from', locHints(r.customer, 'from')) + datalist('lr-to', locHints(r.customer, 'to')) +
        '<p class="muted">Leave From or To blank to match any location on that side. Leave Axles on “Any” unless this rate is only for one truck size. Billing on the lane overrides the customer card; wait, chain-up and other charges still come from the card. A blank FSC uses the card.</p>' +
        '<div class="actions"><button class="btn" id="ll-save">' + icon('check') + ' Save lane</button>' + (r.id ? '<button type="button" class="btn sec danger" data-act="lt-lane-delete" data-id="' + r.id + '" id="ll-delete">Delete</button>' : '') + '</div></form>');
    }
    C.forms['lt-lane'] = function (f, d) {
      if (!admin()) return;
      var id = f.dataset.id || null, name = C.str(d.customer);
      if (!name) return C.toast('Enter the customer name.');
      if (!customerRow(name) && !defaultRow()) return C.toast('Add a customer rate card first, then add lanes under it.');
      var axles = C.int(d.axles);
      if (d.axles && axles == null) return C.toast('Axles must be a number between 1 and 20.');
      if (axles != null && (axles < 1 || axles > 20)) return C.toast('Axles must be between 1 and 20.');
      var m = { rate_m3: C.num(d.rate_m3), rate_hour: C.num(d.rate_hour), fsc_value: C.num(d.fsc_value) };
      if ([m.rate_m3, m.rate_hour, m.fsc_value].some(function (x) { return x != null && (x < 0 || x > 100000); })) return C.toast('Rates must be between 0 and 100000.');
      var basis = ['m3', 'hourly'].indexOf(d.basis) >= 0 ? d.basis : 'both';
      if (basis === 'm3' && m.rate_m3 == null) return C.toast('Volume billing needs a $ per m³ rate.');
      if (basis === 'hourly' && m.rate_hour == null) return C.toast('Hourly billing needs a $ per hour rate.');
      if (basis === 'both' && m.rate_m3 == null && m.rate_hour == null) return C.toast('Enter a $ per m³ or $ per hour rate.');
      var row = { customer: name, from_location: C.str(d.from_location), to_location: C.str(d.to_location), axles: axles };
      var clash = S().list('lane_rates').filter(function (l) { return l.id !== id && sameLane(l, row); })[0];
      if (clash) return C.toast('There is already a lane for this customer, from/to and axle count.');
      var old = id ? S().get('lane_rates', id) : null;
      var fscType = d.fsc_type === '' || d.fsc_type == null ? null : (['none', 'percent', 'hour', 'm3'].indexOf(d.fsc_type) >= 0 ? d.fsc_type : null);
      S().save('lane_rates', Object.assign({}, old || {}, m, { id: id || window.FleetSync.uuid(), customer: name, from_location: row.from_location, to_location: row.to_location, axles: axles,
        basis: basis, fsc_type: fscType, fsc_effective: C.dt(d.fsc_effective), effective_date: C.dt(d.effective_date), source: C.str(d.source), confidence: d.confidence === 'unknown' ? 'unknown' : 'known', notes: C.str(d.notes), created_by: old ? old.created_by : me().id, deleted: false }))
        .then(function () { C.flash('ok', 'Lane saved.'); C.go('#/load-rates'); }).catch(function (e) { C.toast('Could not save: ' + (e && e.message || e)); });
    };
    C.acts['lt-lane-delete'] = function (el) {
      if (!admin()) return;
      var row = S().get('lane_rates', el.dataset.id); if (!row) return;
      if (!window.confirm('Delete the lane ' + (row.from_location || 'any') + ' → ' + (row.to_location || 'any') + (row.customer ? ' (' + row.customer + ')' : '') + '? Tickets that are not approved yet will fall back to another matching lane or the customer card.')) return;
      S().remove('lane_rates', el.dataset.id).then(function () { C.flash('ok', 'Lane deleted.'); C.go('#/load-rates'); });
    };
    function pageAxleForm(q, id) {
      if (!admin()) return C.go('#/loads');
      var r = id === 'new' ? null : S().get('customer_axle_rates', id);
      if (id !== 'new' && !r) return C.layout('Axle rate', '<h1>Axle rate</h1><div class="card muted">That axle rate is not on this device. <a href="#/load-rates">Back to rates</a></div>');
      r = r || { customer: q.customer || '', basis: 'both', confidence: 'known' };
      var nf = function (l, n, x) { return C.field(l, n, x == null ? '' : x, { type: 'number', step: '0.01', extra: 'min="0" max="100000" inputmode="decimal"' }); };
      var axOpts = axleOptions().map(function (n) { return [String(n), n + ' axles']; });
      if (r.axles != null && !axOpts.some(function (o) { return o[0] === String(r.axles); })) axOpts.unshift([String(r.axles), r.axles + ' axles']);
      C.layout(r.id ? 'Axle rate' : 'New axle rate',
        '<div class="page-head"><div><div class="eyebrow"><a href="#/load-rates">Rates</a></div><h1>' + (r.id ? esc((r.customer || '') + ' · ' + (r.axles || '') + ' axles') : 'New axle rate') + '</h1></div></div>' +
        '<form data-form="lt-axle" data-id="' + (r.id || '') + '" class="card" id="la-form"><div class="grid">' +
        C.field('Customer *', 'customer', r.customer || '', { required: true, extra: 'list="lr-customers" autocomplete="off"' }) +
        C.select('Axles *', 'axles', [['', '— pick axles —']].concat(axOpts), r.axles == null ? '' : String(r.axles)) +
        C.select('Billing', 'basis', BASIS, r.basis) + nf('$ per m³', 'rate_m3', r.rate_m3) + nf('$ per hour', 'rate_hour', r.rate_hour) +
        C.select('Fuel surcharge', 'fsc_type', [['', 'Use customer card']].concat(FSC_TYPES), r.fsc_type || '') + nf('FSC value', 'fsc_value', r.fsc_value) + C.field('FSC effective date', 'fsc_effective', r.fsc_effective || '', { type: 'date' }) +
        C.field('Rates effective date', 'effective_date', r.effective_date || '', { type: 'date' }) + C.field('Source', 'source', r.source || '') +
        C.select('Confidence', 'confidence', [['known', 'Known — from a rate sheet'], ['unknown', 'Unknown / manual — entered by hand']], r.confidence || 'known') + '</div>' +
        C.field('Notes', 'notes', r.notes || '', { type: 'textarea' }) + datalist('lr-customers', distinct('customer')) +
        '<p class="muted">This rate applies when the ticket has this axle count and no matching lane. Wait, chain-up and other charges still come from the customer card.</p>' +
        '<div class="actions"><button class="btn" id="la-save">' + icon('check') + ' Save axle rate</button>' + (r.id ? '<button type="button" class="btn sec danger" data-act="lt-axle-delete" data-id="' + r.id + '" id="la-delete">Delete</button>' : '') + '</div></form>');
    }
    C.forms['lt-axle'] = function (f, d) {
      if (!admin()) return;
      var id = f.dataset.id || null, name = C.str(d.customer), axles = C.int(d.axles);
      if (!name) return C.toast('Enter the customer name.');
      if (axles == null || axles < 1 || axles > 20) return C.toast('Pick an axle count.');
      if (!customerRow(name)) return C.toast('Add a customer rate card first, then add axle rates under it.');
      var m = { rate_m3: C.num(d.rate_m3), rate_hour: C.num(d.rate_hour), fsc_value: C.num(d.fsc_value) };
      if ([m.rate_m3, m.rate_hour, m.fsc_value].some(function (x) { return x != null && (x < 0 || x > 100000); })) return C.toast('Rates must be between 0 and 100000.');
      var basis = ['m3', 'hourly'].indexOf(d.basis) >= 0 ? d.basis : 'both';
      if (basis === 'm3' && m.rate_m3 == null) return C.toast('Volume billing needs a $ per m³ rate.');
      if (basis === 'hourly' && m.rate_hour == null) return C.toast('Hourly billing needs a $ per hour rate.');
      var clash = axleRows(name).filter(function (r) { return r.id !== id && +r.axles === axles; })[0];
      if (clash) return C.toast('There is already an axle rate for this customer and axle count.');
      var old = id ? S().get('customer_axle_rates', id) : null;
      var fscType = d.fsc_type === '' || d.fsc_type == null ? null : (['none', 'percent', 'hour', 'm3'].indexOf(d.fsc_type) >= 0 ? d.fsc_type : null);
      S().save('customer_axle_rates', Object.assign({}, old || {}, m, { id: id || window.FleetSync.uuid(), customer: name, axles: axles, basis: basis,
        fsc_type: fscType, fsc_effective: C.dt(d.fsc_effective), effective_date: C.dt(d.effective_date), source: C.str(d.source), confidence: d.confidence === 'unknown' ? 'unknown' : 'known', notes: C.str(d.notes), created_by: old ? old.created_by : me().id, deleted: false }))
        .then(function () { C.flash('ok', 'Axle rate saved.'); C.go('#/load-rates'); }).catch(function (e) { C.toast('Could not save: ' + (e && e.message || e)); });
    };
    C.acts['lt-axle-delete'] = function (el) {
      if (!admin()) return;
      var row = S().get('customer_axle_rates', el.dataset.id); if (!row) return;
      if (!window.confirm('Delete the ' + (row.axles || '') + '-axle rate' + (row.customer ? ' for ' + row.customer : '') + '? Tickets that are not approved yet will use the customer card (or a lane).')) return;
      S().remove('customer_axle_rates', el.dataset.id).then(function () { C.flash('ok', 'Axle rate deleted.'); C.go('#/load-rates'); });
    };
    function buildLaneImport(text, filename) {
      var table = parseCsv(text);
      if (!table.length) return { kind: 'lane', rows: [], errors: ['The file is empty.'], file: filename };
      var map = csvHeaderMap(table[0]), errors = [], groups = {};
      if (map.customer == null || map.charge_type == null || map.rate == null) return { kind: 'lane', rows: [], errors: ['The header must include customer, charge_type and rate columns (plus from_location, to_location, unit, effective_date, source, confidence, and optional axles).'], file: filename };
      table.slice(1).forEach(function (row, n) {
        var get = function (k) { return map[k] != null ? String(row[map[k]] == null ? '' : row[map[k]]).trim() : ''; };
        var name = get('customer'), type = get('charge_type'), rate = C.num(get('rate')), unit = get('unit'), notes = get('basis_notes'), eff = C.dt(get('effective_date')), src = get('source'), conf = confOf(get('confidence'));
        var from = get('from_location'), to = get('to_location'), axles = C.int(get('axles'));
        var line = 'Row ' + (n + 2);
        if (!name) { errors.push(line + ': missing customer.'); return; }
        if (!type) { errors.push(line + ': missing charge_type.'); return; }
        if (rate == null) { errors.push(line + ': rate must be a number.'); return; }
        if (rate < 0 || rate > 100000) { errors.push(line + ': rate is out of range.'); return; }
        if (get('axles') && (axles == null || axles < 1 || axles > 20)) { errors.push(line + ': axles must be 1–20.'); return; }
        if (/^lane unknown$/i.test(from) || /^lane unknown$/i.test(to)) { errors.push(line + ': from/to is “lane unknown” — skipped (enter real locations).'); return; }
        var key = [custKey(name), locKey(from), locKey(to), axles || 0].join('|');
        var g = groups[key] || (groups[key] = { customer: name, from_location: from, to_location: to, axles: axles, basis: 'both', rate_m3: null, rate_hour: null, fsc_type: null, fsc_value: null, fsc_effective: null, effective_date: null, source: '', confidence: 'known', notes: '' });
        var kind = kindOf(type, unit), u = unitOf(unit, kind);
        if (kind === 'm3') g.rate_m3 = rate;
        else if (kind === 'hour') g.rate_hour = rate;
        else if (kind === 'fsc') { g.fsc_type = u === 'hour' ? 'hour' : u === 'm3' ? 'm3' : 'percent'; g.fsc_value = rate; g.fsc_effective = eff || g.fsc_effective; }
        else if (kind === 'wait' || kind === 'chain') { errors.push(line + ': wait and chain-up stay on the customer card, not the lane.'); return; }
        else { errors.push(line + ': lanes only import m³, hourly or FSC rates.'); return; }
        var b = basisOf(notes); if (b) g.basis = b;
        if (eff && !g.effective_date) g.effective_date = eff;
        if (src && !g.source) g.source = src;
        if (conf === 'unknown') g.confidence = 'unknown';
        if (notes && !g.notes) g.notes = notes;
      });
      var rows = Object.keys(groups).map(function (k) {
        var g = groups[k], existing = S().list('lane_rates').filter(function (l) { return sameLane(l, g); })[0];
        g.action = existing ? 'update' : 'new'; g.existing_id = existing ? existing.id : null;
        if (g.basis === 'both' && g.rate_m3 != null && g.rate_hour == null) g.basis = 'm3';
        if (g.basis === 'both' && g.rate_hour != null && g.rate_m3 == null) g.basis = 'hourly';
        return g;
      }).sort(function (a, b) { return String(a.customer).localeCompare(String(b.customer)) || laneLabel(a).localeCompare(laneLabel(b), 'en', { numeric: true }); });
      return { kind: 'lane', rows: rows, errors: errors, file: filename };
    }
    function importLaneCsvFile(file) {
      if (!admin()) return;
      if (!file || (file.size && file.size > 2 * 1024 * 1024)) return C.toast('Please choose a CSV under 2 MB.');
      var reader = new FileReader();
      reader.onload = function () {
        IMPORT = buildLaneImport(String(reader.result || ''), file.name);
        if (!IMPORT.rows.length) { C.toast(IMPORT.errors[0] || 'Nothing to import.'); IMPORT = null; return; }
        C.go('#/load-rates');
      };
      reader.onerror = function () { C.toast('Could not read that file.'); };
      reader.readAsText(file);
    }
    C.acts['lt-lane-import-save'] = function () {
      if (!admin() || !IMPORT || IMPORT.kind !== 'lane' || !IMPORT.rows.length) return;
      var rows = IMPORT.rows.slice();
      rows.reduce(function (p, r) {
        return p.then(function () {
          var old = r.existing_id ? S().get('lane_rates', r.existing_id) : null;
          return S().save('lane_rates', Object.assign({}, old || {}, {
            id: (old && old.id) || window.FleetSync.uuid(),
            customer: r.customer, from_location: r.from_location || '', to_location: r.to_location || '', axles: r.axles == null ? null : r.axles,
            basis: r.basis, rate_m3: r.rate_m3, rate_hour: r.rate_hour,
            fsc_type: r.fsc_type || null, fsc_value: r.fsc_value, fsc_effective: r.fsc_effective,
            effective_date: r.effective_date || (old && old.effective_date) || null, source: r.source || (old && old.source) || null, confidence: r.confidence,
            notes: r.notes || (old && old.notes) || null, created_by: old ? old.created_by : me().id, deleted: false
          }));
        });
      }, Promise.resolve()).then(function () {
        var n = rows.length; IMPORT = null; C.flash('ok', n + ' lane' + (n === 1 ? '' : 's') + ' imported.'); C.go('#/load-rates');
      }).catch(function (e) { C.toast('Could not import: ' + (e && e.message || e)); });
    };

    // ---------- CSV import of compiled rate sheets ----------
    function parseCsv(text) {
      var rows = [], i = 0, cur = '', row = [], q = false;
      text = String(text || '').replace(/^\ufeff/, '');
      while (i < text.length) {
        var c = text[i];
        if (q) {
          if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; }
          else cur += c;
        } else if (c === '"') q = true;
        else if (c === ',') { row.push(cur); cur = ''; }
        else if (c === '\n' || (c === '\r' && text[i + 1] === '\n')) { row.push(cur); cur = ''; if (row.some(function (x) { return String(x).trim(); })) rows.push(row); row = []; if (c === '\r') i++; }
        else if (c !== '\r') cur += c;
        i++;
      }
      if (cur !== '' || row.length) { row.push(cur); if (row.some(function (x) { return String(x).trim(); })) rows.push(row); }
      return rows;
    }
    function csvHeaderMap(h) {
      var aliases = { customer: 'customer', charge_type: 'charge_type', chargetype: 'charge_type', type: 'charge_type', rate: 'rate', unit: 'unit', units: 'unit', basis_notes: 'basis_notes', basisnotes: 'basis_notes', notes: 'basis_notes', basis: 'basis_notes', effective_date: 'effective_date', effectivedate: 'effective_date', effective: 'effective_date', source: 'source', confidence: 'confidence', status: 'confidence', from_location: 'from_location', from: 'from_location', origin: 'from_location', to_location: 'to_location', to: 'to_location', destination: 'to_location', axles: 'axles', axle: 'axles', axle_count: 'axles' };
      var map = {};
      h.forEach(function (name, i) {
        var k = String(name || '').trim().toLowerCase().replace(/[^\w]+/g, '_').replace(/^_|_$/g, '');
        if (aliases[k]) map[aliases[k]] = i;
      });
      return map;
    }
    function kindOf(type, unit) {
      var t = String(type || '').trim().toLowerCase(), u = String(unit || '').trim().toLowerCase();
      if (/^(m3|m³|volume|vol|per_?m3|rate_m3|\$\/m3)$/.test(t) || (t === 'rate' && /m3|m³/.test(u))) return 'm3';
      if (/^(hour|hourly|hours|per_?hour|rate_hour|\$\/h)$/.test(t) || (t === 'rate' && /hour|hr/.test(u))) return 'hour';
      if (/^(wait|wait_?hours?)$/.test(t)) return 'wait';
      if (/^(chain|chain-?up|chainup)$/.test(t)) return 'chain';
      if (/^(fsc|fuel|fuel_?surcharge)$/.test(t)) return 'fsc';
      return 'other';
    }
    function unitOf(unit, kind) {
      var u = String(unit || '').trim().toLowerCase();
      if (/%|percent|pct/.test(u)) return 'percent';
      if (/m3|m³/.test(u)) return 'm3';
      if (/hour|hr/.test(u)) return 'hour';
      if (/ticket/.test(u)) return 'ticket';
      if (/flat|each|lump/.test(u)) return 'flat';
      if (kind === 'fsc') return 'percent';
      if (kind === 'm3' || kind === 'hour') return kind;
      return 'flat';
    }
    function confOf(v) { v = String(v || '').trim().toLowerCase(); return /unknown|manual|estimate|guess|hand|low/.test(v) ? 'unknown' : 'known'; }
    function basisOf(notes) {
      var n = String(notes || '').toLowerCase();
      if (/volume only|m3 only|per m/.test(n) && !/hour/.test(n)) return 'm3';
      if (/hourly only|hour only/.test(n)) return 'hourly';
      if (/both/.test(n)) return 'both';
      return null;
    }
    function buildImport(text, filename) {
      var table = parseCsv(text);
      if (!table.length) return { rows: [], errors: ['The file is empty.'], file: filename };
      var map = csvHeaderMap(table[0]), errors = [], groups = {};
      if (map.customer == null || map.charge_type == null || map.rate == null) return { rows: [], errors: ['The header must include customer, charge_type and rate columns (plus unit, basis_notes, effective_date, source, confidence).'], file: filename };
      table.slice(1).forEach(function (row, n) {
        var get = function (k) { return map[k] != null ? String(row[map[k]] == null ? '' : row[map[k]]).trim() : ''; };
        var rawName = get('customer'), isDef = !rawName || /^default$/i.test(rawName), name = isDef ? 'Default' : rawName;
        var type = get('charge_type'), rate = C.num(get('rate')), unit = get('unit'), notes = get('basis_notes'), eff = C.dt(get('effective_date')), src = get('source'), conf = confOf(get('confidence'));
        var line = 'Row ' + (n + 2);
        if (!type) { errors.push(line + ': missing charge_type.'); return; }
        if (rate == null) { errors.push(line + ': rate must be a number.'); return; }
        if (rate < 0 || rate > 100000) { errors.push(line + ': rate is out of range.'); return; }
        var key = isDef ? '__default__' : custKey(name);
        var g = groups[key] || (groups[key] = { customer: isDef ? null : name, is_default: isDef, basis: 'both', rate_m3: null, rate_hour: null, rate_wait: null, chainup_charge: null, fsc_type: 'none', fsc_value: null, fsc_effective: null, other_charges: [], effective_date: null, source: '', confidence: 'known', notes: '' });
        var kind = kindOf(type, unit), u = unitOf(unit, kind);
        if (kind === 'm3') g.rate_m3 = rate;
        else if (kind === 'hour') g.rate_hour = rate;
        else if (kind === 'wait') g.rate_wait = rate;
        else if (kind === 'chain') g.chainup_charge = rate;
        else if (kind === 'fsc') { g.fsc_type = u === 'hour' ? 'hour' : u === 'm3' ? 'm3' : 'percent'; g.fsc_value = rate; g.fsc_effective = eff || g.fsc_effective; }
        else g.other_charges.push({ name: type, amount: rate, unit: u === 'percent' ? 'flat' : u, auto: /auto|always|yes/.test(notes.toLowerCase()) });
        var b = basisOf(notes); if (b) g.basis = b;
        if (eff && !g.effective_date) g.effective_date = eff;
        if (src && !g.source) g.source = src;
        if (conf === 'unknown') g.confidence = 'unknown';
        if (notes && kind !== 'other' && !g.notes) g.notes = notes;
      });
      var rows = Object.keys(groups).map(function (k) {
        var g = groups[k], existing = g.is_default ? defaultRow() : customerRow(g.customer);
        g.action = existing ? 'update' : 'new'; g.existing_id = existing ? existing.id : null;
        if (g.basis === 'both' && g.rate_m3 != null && g.rate_hour == null) g.basis = 'm3';
        if (g.basis === 'both' && g.rate_hour != null && g.rate_m3 == null) g.basis = 'hourly';
        return g;
      }).sort(function (a, b) { return (a.is_default ? 0 : 1) - (b.is_default ? 0 : 1) || String(a.customer).localeCompare(String(b.customer)); });
      return { rows: rows, errors: errors, file: filename };
    }
    function importCsvFile(file) {
      if (!admin()) return;
      if (!file || (file.size && file.size > 2 * 1024 * 1024)) return C.toast('Please choose a CSV under 2 MB.');
      var reader = new FileReader();
      reader.onload = function () {
        IMPORT = buildImport(String(reader.result || ''), file.name);
        IMPORT.kind = 'customer';
        if (!IMPORT.rows.length) { C.toast(IMPORT.errors[0] || 'Nothing to import.'); IMPORT = null; return; }
        C.go('#/load-rates');
      };
      reader.onerror = function () { C.toast('Could not read that file.'); };
      reader.readAsText(file);
    }
    C.acts['lt-import-cancel'] = function () { IMPORT = null; C.go('#/load-rates'); };
    C.acts['lt-import-save'] = function () {
      if (!admin() || !IMPORT || !IMPORT.rows.length) return;
      var rows = IMPORT.rows.slice();
      rows.reduce(function (p, r) {
        return p.then(function () {
          var old = r.existing_id ? S().get('customer_rates', r.existing_id) : (r.is_default ? defaultRow() : customerRow(r.customer));
          var mergedOc = normCharges((old && old.other_charges) || []).reduce(function (acc, c) { acc[c.name.toLowerCase()] = c; return acc; }, {});
          r.other_charges.forEach(function (c) { mergedOc[c.name.toLowerCase()] = c; });
          return S().save('customer_rates', Object.assign({}, old || {}, {
            id: (old && old.id) || (r.is_default ? DEFAULT_ID : window.FleetSync.uuid()),
            customer: r.is_default ? null : r.customer, is_default: !!r.is_default, basis: r.basis,
            rate_m3: r.rate_m3, rate_hour: r.rate_hour, rate_wait: WAIT_ALL, chainup_charge: r.chainup_charge,
            fsc_type: r.fsc_type, fsc_value: r.fsc_value, fsc_effective: r.fsc_effective, other_charges: Object.keys(mergedOc).map(function (k) { return mergedOc[k]; }),
            effective_date: r.effective_date || (old && old.effective_date) || null, source: r.source || (old && old.source) || null, confidence: r.confidence,
            notes: r.notes || (old && old.notes) || null, created_by: old ? old.created_by : me().id, deleted: false
          }));
        });
      }, Promise.resolve()).then(function () {
        var n = rows.length; IMPORT = null; C.flash('ok', n + ' rate' + (n === 1 ? '' : 's') + ' imported.'); C.go('#/load-rates');
      }).catch(function (e) { C.toast('Could not import: ' + (e && e.message || e)); });
    };


    // ---------- Excel export (SheetJS, loaded on demand from the app files so it works offline) ----------
    function loadXLSX() {
      if (window.XLSX) return Promise.resolve(window.XLSX);
      return new Promise(function (res, rej) {
        var s = document.createElement('script'); s.src = 'js/vendor/xlsx.mini.min.js';
        s.onload = function () { window.XLSX ? res(window.XLSX) : rej(new Error('Excel exporter did not load')); };
        s.onerror = function () { rej(new Error('Could not load the Excel exporter. Open the app once with service, then try again.')); };
        document.head.appendChild(s);
      });
    }
    function asDate(s) { var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s || ''); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null; }
    function asDT(s) { if (!s) return null; var d = new Date(s); return isNaN(d) ? null : d; }
    var MONEY = '"$"#,##0.00';
    function billedAmt(t) {
      if (!hasMainRate(ratesFor(t))) return null;
      var a = amounts(t);
      return r2((a.vol || 0) + (a.hr || 0) + (a.wait || 0));
    }
    function cols() {
      var A = admin();
      if (A) {
        var am = function (k) { return function (t) { return hasMainRate(ratesFor(t)) ? amounts(t)[k] : null; }; };
        return [
          ['Date', function (t) { return asDate(t.ticket_date); }, 11], ['Ticket #', function (t) { return t.ticket_number || ''; }, 12],
          ['Unit', function (t) { return unitLabel(t.unit_id); }, 10], ['Driver', function (t) { return driverLabel(t.driver_id, t.driver_name); }, 18],
          ['Customer', function (t) { return t.customer || ''; }, 20],
          ['Hours', function (t) { return t.hours == null ? null : +t.hours; }, 8],
          ['m³', function (t) { return t.volume_m3 == null ? null : +t.volume_m3; }, 8],
          ['Billed', billedAmt, 12], ['FSC', am('fsc'), 10], ['Total', am('total'), 12]
        ];
      }
      var c = [
        ['Date', function (t) { return asDate(t.ticket_date); }, 11], ['Ticket #', function (t) { return t.ticket_number || ''; }, 12], ['Driver', function (t) { return driverLabel(t.driver_id); }, 18],
        ['Truck', function (t) { return unitLabel(t.unit_id); }, 9], ['Trailer', function (t) { return unitLabel(t.trailer_id); }, 9],
        ['Axles', function (t) { return t.axles != null ? +t.axles : ''; }, 7],
        ['Customer', function (t) { return t.customer || ''; }, 20],
        ['PO / AFE', function (t) { return t.po_afe || ''; }, 14], ['From (LSD / site)', function (t) { return t.from_location || ''; }, 22], ['To (facility / LSD)', function (t) { return t.to_location || ''; }, 22],
        ['Product', function (t) { return t.product || ''; }, 16], ['Volume (m³)', function (t) { return t.volume_m3 == null ? null : +t.volume_m3; }, 11],
        ['Hours', function (t) { return t.hours == null ? null : +t.hours; }, 7],
        ['Wait hours', function (t) { return t.wait_hours == null ? null : +t.wait_hours; }, 10], ['Chain-ups', function (t) { return +t.chain_ups || 0; }, 10]];
      var empty = function () { return null; };
      insertAfter(c, 'Volume (m³)', [['m³ rate', empty, 10]]);
      insertAfter(c, 'Hours', [['Rate', empty, 10]]);
      insertAfter(c, 'Wait hours', [['Wait rate', empty, 10]]);
      insertAfter(c, 'Chain-ups', [['Chain-up rate', empty, 12], ['Total', empty, 12], ['My %', function (t) { return unpaidUnit(t) ? 0 : ''; }, 8], ['My pay', empty, 12]]);
      return c.concat([
        ['Status', function (t) { return t.status === 'approved' ? 'Approved' : 'Submitted'; }, 10], ['Approved by', function (t) { return t.approved_by ? C.driverName(t.approved_by, t.approved_by_name) : ''; }, 16],
        ['Approved at', function (t) { return asDT(t.approved_at); }, 17], ['Notes', function (t) { return t.notes || ''; }, 40], ['Photos', function (t) { return (t.photo_paths || []).length; }, 7],
        ['Entered', function (t) { return asDT(t.created_at); }, 17], ['Last changed', function (t) { return asDT(t.updated_at); }, 17], ['Ticket ID', function (t) { return t.id; }, 37]]);
    }
    function insertAfter(arr, name, items) {
      var i = -1, n, args;
      for (n = 0; n < arr.length; n++) if (arr[n][0] === name) { i = n; break; }
      if (i < 0) return;
      args = [i + 1, 0];
      for (n = 0; n < items.length; n++) args.push(items[n]);
      arr.splice.apply(arr, args);
    }
    function colLetter(n) {
      var s = '', i = n + 1, m;
      while (i) { m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); }
      return s;
    }
    function colIndex(COLS, name) {
      var i;
      for (i = 0; i < COLS.length; i++) if (COLS[i][0] === name) return i;
      return -1;
    }
    function sheetRef(name) { return "'" + String(name || '').replace(/'/g, "''") + "'"; }
    function rowTotalF(volCol, volRateCol, hoursCol, rateCol, waitCol, waitRateCol, chainCol, chainRateCol, row) {
      var v = colLetter(volCol) + row, vr = colLetter(volRateCol) + row;
      var h = colLetter(hoursCol) + row, r = colLetter(rateCol) + row;
      var w = colLetter(waitCol) + row, wr = colLetter(waitRateCol) + row;
      var c = colLetter(chainCol) + row, cr = colLetter(chainRateCol) + row;
      var dH = 'Summary!$B$1', dM = 'Summary!$F$1', dC = 'Summary!$H$1';
      var noM = 'OR(' + v + '="",AND(' + vr + '="",' + dM + '=""))';
      var noH = 'OR(' + h + '="",AND(' + r + '="",' + dH + '=""))';
      var noW = 'OR(' + w + '="",AND(' + wr + '="",' + dH + '=""))';
      var noC = 'OR(' + c + '="",AND(' + cr + '="",' + dC + '=""))';
      var mAmt = 'IF(' + noM + ',0,' + v + '*IF(' + vr + '="",' + dM + ',' + vr + '))';
      var hAmt = 'IF(' + noH + ',0,' + h + '*IF(' + r + '="",' + dH + ',' + r + '))';
      var wAmt = 'IF(' + noW + ',0,' + w + '*IF(' + wr + '="",' + dH + ',' + wr + '))';
      var cAmt = 'IF(' + noC + ',0,' + c + '*IF(' + cr + '="",' + dC + ',' + cr + '))';
      return 'IF(AND(' + noM + ',' + noH + ',' + noW + ',' + noC + '),"",' + mAmt + '+' + hAmt + '+' + wAmt + '+' + cAmt + ')';
    }
    function myPayF(totCol, pctCol, row) {
      var t = colLetter(totCol) + row, p = colLetter(pctCol) + row, d = 'Summary!$D$1';
      return 'IF(' + t + '="","",IF(AND(' + p + '="",' + d + '=""),"",' + t + '*IF(' + p + '="",' + d + ',' + p + ')))';
    }
    var PCT = '0%';
    function applyDriverPayFormulas(X, ws, COLS, ticketCount) {
      var vol = colIndex(COLS, 'Volume (m³)'), volRate = colIndex(COLS, 'm³ rate');
      var hours = colIndex(COLS, 'Hours'), rate = colIndex(COLS, 'Rate');
      var wait = colIndex(COLS, 'Wait hours'), waitRate = colIndex(COLS, 'Wait rate');
      var chain = colIndex(COLS, 'Chain-ups'), chainRate = colIndex(COLS, 'Chain-up rate');
      var tot = colIndex(COLS, 'Total'), myPct = colIndex(COLS, 'My %'), myPay = colIndex(COLS, 'My pay');
      if (hours < 0 || rate < 0 || volRate < 0 || chainRate < 0 || tot < 0) return 0;
      var lastData = ticketCount + EXPORT_BLANK_ROWS;
      var set = function (r0, c, obj) { ws[X.utils.encode_cell({ r: r0, c: c })] = obj; };
      var r, row;
      for (r = 1; r <= lastData; r++) {
        row = r + 1;
        set(r, volRate, { t: 'n', z: MONEY });
        set(r, rate, { t: 'n', z: MONEY });
        set(r, waitRate, { t: 'n', z: MONEY });
        set(r, chainRate, { t: 'n', z: MONEY });
        set(r, tot, { t: 'n', f: rowTotalF(vol, volRate, hours, rate, wait, waitRate, chain, chainRate, row), z: MONEY });
        set(r, myPct, ws[X.utils.encode_cell({ r: r, c: myPct })] && ws[X.utils.encode_cell({ r: r, c: myPct })].v === 0 ? { t: 'n', v: 0, z: PCT } : { t: 'n', z: PCT }); // 0% on a load not paid by Anarchy (C855) so it adds no pay
        set(r, myPay, { t: 'n', f: myPayF(tot, myPct, row), z: MONEY });
      }
      var totalRow0 = lastData + 1, first = 2, last = lastData + 1;
      var sumF = function (c) { return 'SUM(' + colLetter(c) + first + ':' + colLetter(c) + last + ')'; };
      set(totalRow0, 0, { t: 's', v: 'Month totals' });
      [tot, myPay].forEach(function (c) { set(totalRow0, c, { t: 'n', f: sumF(c), z: MONEY }); });
      var range = X.utils.decode_range(ws['!ref']);
      range.e.r = Math.max(range.e.r, totalRow0);
      range.e.c = Math.max(range.e.c, COLS.length - 1);
      ws['!ref'] = X.utils.encode_range(range);
      ws['!autofilter'] = { ref: X.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: lastData, c: COLS.length - 1 } }) };
      return totalRow0 + 1;
    }
    // Patch an uncompressed (STORE) .xlsx so every worksheet freezes the header row.

    function crc32(u8) {
      if (!crc32.t) {
        var t = new Uint32Array(256), n, c, k;
        for (n = 0; n < 256; n++) { c = n; for (k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1); t[n] = c; }
        crc32.t = t;
      }
      var crc = 0xFFFFFFFF;
      for (var i = 0; i < u8.length; i++) crc = crc32.t[(crc ^ u8[i]) & 0xFF] ^ (crc >>> 8);
      return (crc ^ 0xFFFFFFFF) >>> 0;
    }
    function u32(u8, o, v) { u8[o] = v & 255; u8[o + 1] = (v >>> 8) & 255; u8[o + 2] = (v >>> 16) & 255; u8[o + 3] = (v >>> 24) & 255; }
    function ru16(u8, o) { return u8[o] | (u8[o + 1] << 8); }
    function ru32(u8, o) { return (u8[o] | (u8[o + 1] << 8) | (u8[o + 2] << 16) | (u8[o + 3] << 24)) >>> 0; }
    function strFrom(u8, o, n) { var s = ''; for (var i = 0; i < n; i++) s += String.fromCharCode(u8[o + i]); return s; }
    function utf8(s) { var o = []; for (var i = 0; i < s.length; i++) o.push(s.charCodeAt(i) & 0xFF); return new Uint8Array(o); }
    var PANE = '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView></sheetViews>';
    var PANE_OLD = '<sheetViews><sheetView workbookViewId="0"/></sheetViews>';
    function freezeXlsxHeaders(buf) {
      var src = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
      var files = [], o = 0;
      while (o + 30 <= src.length && src[o] === 0x50 && src[o + 1] === 0x4b && src[o + 2] === 0x03 && src[o + 3] === 0x04) {
        var method = ru16(src, o + 8), nameLen = ru16(src, o + 26), extraLen = ru16(src, o + 28);
        var comp = ru32(src, o + 18), uncomp = ru32(src, o + 22);
        var name = strFrom(src, o + 30, nameLen);
        var dataStart = o + 30 + nameLen + extraLen;
        var header = src.subarray(o, dataStart);
        var data = src.subarray(dataStart, dataStart + comp);
        var next = dataStart + comp;
        if (method === 0 && /xl\/worksheets\/sheet\d+\.xml$/.test(name)) {
          var text = strFrom(data, 0, data.length), nextText = text;
          if (nextText.indexOf(PANE_OLD) >= 0 && nextText.indexOf('ySplit') < 0) nextText = nextText.split(PANE_OLD).join(PANE);
          if (nextText.indexOf(' t="e"><f>') >= 0) nextText = nextText.split(' t="e"><f>').join('><f>');
          if (nextText.indexOf(' t="e"><v>#NUM!</v></c>') >= 0) nextText = nextText.split(' t="e"><v>#NUM!</v></c>').join('/>');
          if (nextText !== text) {
            data = utf8(nextText);
            var h = new Uint8Array(header);
            u32(h, 14, crc32(data));
            u32(h, 18, data.length);
            u32(h, 22, data.length);
            header = h;
          }
        }
        files.push({ name: name, header: header, data: data, method: method });
        o = next;
      }
      // skip to EOCD if we landed on CD (PK\1\2)
      while (o + 4 <= src.length && !(src[o] === 0x50 && src[o + 1] === 0x4b && src[o + 2] === 0x05 && src[o + 3] === 0x06)) {
        // central dir entry
        if (src[o] === 0x50 && src[o + 1] === 0x4b && src[o + 2] === 0x01 && src[o + 3] === 0x02) {
          var nlen = ru16(src, o + 28), elen = ru16(src, o + 30), clen = ru16(src, o + 32);
          o += 46 + nlen + elen + clen;
        } else break;
      }
      if (o + 22 > src.length || src[o] !== 0x50) throw new Error('Could not patch the Excel file (missing zip end).');
      var commentLen = ru16(src, o + 20);
      var eocdTail = src.subarray(o + 20, o + 22 + commentLen); // comment length + comment, we'll rebuild most of EOCD
      // rebuild
      var locals = [], central = [], offset = 0;
      for (var i = 0; i < files.length; i++) {
        var f = files[i], local = new Uint8Array(f.header.length + f.data.length);
        local.set(f.header, 0); local.set(f.data, f.header.length);
        locals.push(local);
        // build central directory entry from local header fields
        var cd = new Uint8Array(46 + f.name.length);
        cd[0] = 0x50; cd[1] = 0x4b; cd[2] = 0x01; cd[3] = 0x02;
        cd[4] = 20; cd[5] = 0x03; // made by
        // copy version needed through extra len from local (local offset 4, 26 bytes starting version needed)
        for (var j = 0; j < 26; j++) cd[6 + j] = f.header[4 + j];
        // cd layout: 6=ver need, 8=flag, 10=method, 12=time, 14=date, 16=crc, 20=comp, 24=uncomp, 28=namelen, 30=extra, 32=comment, 34=disk, 36=int attrs, 38=ext attrs, 42=offset
        // After copying 26 bytes from local+4 into cd+6: cd[6..31] = local[4..29] which is ver, flag, method, time, date, crc, comp, uncomp, namelen, extra. Good.
        // comment len, disk, int attrs already 0
        u32(cd, 38, 0x81A40000); // ext attrs (optional)
        u32(cd, 42, offset);
        for (var k = 0; k < f.name.length; k++) cd[46 + k] = f.name.charCodeAt(k);
        // If local had extra, we didn't copy extra into CD. SheetJS extras are usually empty.
        var extraLen = ru16(f.header, 28);
        if (extraLen) {
          var cd2 = new Uint8Array(cd.length + extraLen);
          cd2.set(cd, 0);
          cd2.set(f.header.subarray(30 + f.name.length, 30 + f.name.length + extraLen), 46 + f.name.length);
          cd = cd2;
        }
        central.push(cd);
        offset += local.length;
      }
      var cdOff = offset, cdSize = 0;
      central.forEach(function (c) { cdSize += c.length; });
      var eocd = new Uint8Array(22 + commentLen);
      eocd[0] = 0x50; eocd[1] = 0x4b; eocd[2] = 0x05; eocd[3] = 0x06;
      eocd[8] = files.length & 255; eocd[9] = (files.length >> 8) & 255;
      eocd[10] = eocd[8]; eocd[11] = eocd[9];
      u32(eocd, 12, cdSize);
      u32(eocd, 16, cdOff);
      if (commentLen) eocd.set(src.subarray(o + 20, o + 22 + commentLen), 20);
      var outLen = cdOff + cdSize + eocd.length, out = new Uint8Array(outLen), p = 0;
      locals.forEach(function (b) { out.set(b, p); p += b.length; });
      central.forEach(function (b) { out.set(b, p); p += b.length; });
      out.set(eocd, p);
      return out;
    }


    var EXPORT_BLANK_ROWS = 5;
    function ticketsByMonth(list) {
      var map = {}, keys = [];
      (list || []).forEach(function (t) {
        var k = String(t.ticket_date || '').slice(0, 7) || 'unknown';
        if (!map[k]) { map[k] = []; keys.push(k); }
        map[k].push(t);
      });
      keys.sort().reverse();
      keys.forEach(function (k) {
        map[k].sort(function (a, b) {
          return String(a.ticket_date || '').localeCompare(String(b.ticket_date || '')) || String(a.created_at || '').localeCompare(String(b.created_at || ''));
        });
      });
      return keys.map(function (k) { return { key: k, name: monthSheetName(k), tickets: map[k] }; });
    }
    function styleTicketSheet(X, ws, COLS) {
      if (!ws['!ref']) return ws;
      var range = X.utils.decode_range(ws['!ref']);
      for (var r = 1; r <= range.e.r; r++) {
        COLS.forEach(function (c, ci) {
          var cell = ws[X.utils.encode_cell({ r: r, c: ci })]; if (!cell) return;
          if (cell.t === 'd') cell.z = ci === 0 ? 'yyyy-mm-dd' : 'yyyy-mm-dd hh:mm';
          else if (cell.t === 'n' && /\$/.test(c[0])) cell.z = MONEY;
          else if (cell.t === 'n' && /^(m³ rate|Rate|Wait rate|Chain-up rate|Total|Billed|FSC|My pay|Est\. total|Est\. my pay)$/.test(c[0])) cell.z = MONEY;
          else if (cell.t === 'n' && c[0] === 'My %') cell.z = PCT;
          else if (cell.t === 'n' && /^(Volume \(m³\)|m³|Hours|Wait hours)$/.test(c[0])) cell.z = '0.00';
        });
      }
      ws['!cols'] = COLS.map(function (c) { return { wch: c[2] }; });
      ws['!autofilter'] = { ref: ws['!ref'] };
      return ws;
    }
    function sheetAoa(X, COLS, tickets) {
      var aoa = [COLS.map(function (c) { return c[0]; })].concat(tickets.map(function (t) { return COLS.map(function (c) { return c[1](t); }); }));
      if (admin()) {
        var tot = sum(tickets);
        aoa.push(['Month totals', tot.n, '', '', '', r2(tot.hours), r2(tot.m3), r2(tot.ab), r2(tot.af), r2(tot.amt)]);
      } else {
        var blanks = COLS.map(function () { return ''; });
        for (var i = 0; i < EXPORT_BLANK_ROWS; i++) aoa.push(blanks.slice());
      }
      var ws = styleTicketSheet(X, X.utils.aoa_to_sheet(aoa, { cellDates: true }), COLS);
      var totalRow = 0;
      if (!admin()) totalRow = applyDriverPayFormulas(X, ws, COLS, tickets.length);
      else {
        var last = aoa.length - 1;
        ['Billed', 'FSC', 'Total'].forEach(function (name) {
          var ci = colIndex(COLS, name), cell = ws[X.utils.encode_cell({ r: last, c: ci })];
          if (cell) cell.z = MONEY;
        });
        if (ws['!autofilter']) ws['!autofilter'] = { ref: 'A1:' + colLetter(COLS.length - 1) + (tickets.length + 1) };
      }
      return { ws: ws, totalRow: totalRow };
    }

    function buildWorkbook(X, list, f) {
      var A = admin(), wb = X.utils.book_new(), COLS = cols();
      // admin: the ticket sheets list every ticket, the Summary leaves units reported separately out and shows them in their own block
      var sp = splitTickets(list, f), mainList = sp.main, groups = ticketsByMonth(list), mGroups = ticketsByMonth(mainList), totalRows = {};
      groups.forEach(function (g) {
        var built = sheetAoa(X, COLS, g.tickets);
        totalRows[g.name] = built.totalRow;
        X.utils.book_append_sheet(wb, built.ws, g.name.slice(0, 31));
      });
      var desc = ['Month: ' + (f.month === 'all' ? ('All months of ' + (f.year || year0())) : monthLabel(f.month))];
      if (f.unit) desc.push('Unit: ' + unitLabel(f.unit)); if (f.driver) desc.push('Driver: ' + driverLabel(f.driver));
      if (A && f.rv) desc.push('Report: ' + rvLabel(f.rv));
      if (f.customer) desc.push('Customer: ' + f.customer); if (f.status) desc.push('Status: ' + f.status); if (f.q) desc.push('Search: ' + f.q);
      if (!A) desc.push('Driver: ' + me().name);
      var T, moneyRows = [];
      if (!A) {
        T = [
          ['Default rate (/h)', null, 'Default %', null, 'Default m³ rate', null, 'Default chain-up rate', null, 'Used when a row\'s Rate, m³ rate, Chain-up rate or My % is blank. Your estimates, not company rates.'],
          [],
          [(C.DB.settings.company_name || 'Fleet') + ' — load ticket summary'],
          [desc.join(' · ')],
          ['Exported ' + C.fmtDT(new Date().toISOString()) + ' by ' + me().name],
          [],
          ['This workbook is editable. Enter your own Rate after Hours, Wait rate after Wait hours, m³ rate after Volume, and Chain-up rate after Chain-ups. Total at the end of the row is Hours × Rate + Wait hours × Wait rate + m³ × m³ rate + Chain-ups × Chain-up rate. Enter My % as your share of the ticket (for example 25 for 25%) to get My pay. Formulas also work in the blank rows at the bottom of each month. The default rates and default % at the top of this sheet are used when a row is left blank.'],
          ['This driver copy has no company rates or dollar amounts. The rate, Total and My pay columns are for your own estimates.'],
          []
        ];
      } else {
        T = [[(C.DB.settings.company_name || 'Fleet') + ' — load ticket summary'], [desc.join(' · ')], ['Exported ' + C.fmtDT(new Date().toISOString()) + ' by ' + me().name], []];
        T.push(['Billed is line-haul + wait. Total includes wait, chain-ups, other and FSC.']);
        T.push([]);
      }
      var line = function (label, x) {
        if (A) return [label, x.n, r2(x.hours), r2(x.m3), r2(x.ab), r2(x.af), r2(x.amt)];
        return [label, x.n, r2(x.m3), r2(x.hours), r2(x.wait), x.chain];
      };
      var heads = A ? ['Tickets', 'Hours', 'm³', 'Billed', 'FSC', 'Total'] : ['Tickets', 'Volume (m³)', 'Hours', 'Wait hours', 'Chain-ups'];
      var block = function (title, rows, tl, totalLabel) {
        T.push([title].concat(heads));
        rows.forEach(function (x) { T.push(line(x.label, x)); if (A) moneyRows.push(T.length - 1); });
        T.push(line(totalLabel || 'Total', sum(tl || mainList))); if (A) moneyRows.push(T.length - 1); T.push([]);
      };
      T.push(['Loads by month'].concat(A ? heads : heads.concat(['Est. total', 'Est. my pay'])));
      var monthHeader = T.length - 1;
      mGroups.forEach(function (g) { var x = sum(g.tickets); x.label = g.name; T.push(line(x.label, x)); if (A) moneyRows.push(T.length - 1); });
      T.push(line('Total', sum(mainList))); if (A) moneyRows.push(T.length - 1);
      var monthTotalRow = T.length - 1;
      T.push([]);
      block('By unit (truck)', byUnit(mainList)); if (A) block('By driver', byDriver(mainList)); block('By customer', byCustomer(mainList)); if (A) { block('By lane', byLane(mainList)); block('By axles', byAxles(mainList)); }
      if (A && sp.sep.length) block(sepTitle() + ' (not in the totals above)', bySepUnit(sp.sep), sp.sep, 'Subtotal');
      var ws2 = X.utils.aoa_to_sheet(T);
      if (A) moneyRows.forEach(function (ri) { for (var ci = 4; ci <= 6; ci++) { var cell = ws2[X.utils.encode_cell({ r: ri, c: ci })]; if (cell) cell.z = MONEY; } });
      if (!A) {
        ws2['B1'] = { t: 'n', z: MONEY };
        ws2['D1'] = { t: 'n', z: PCT };
        ws2['F1'] = { t: 'n', z: MONEY };
        ws2['H1'] = { t: 'n', z: MONEY };
        var ttCol = colLetter(colIndex(COLS, 'Total')), payCol = colLetter(colIndex(COLS, 'My pay'));
        groups.forEach(function (g, i) {
          var r0 = monthHeader + 1 + i, tr = totalRows[g.name], ref = sheetRef(g.name.slice(0, 31));
          ws2[X.utils.encode_cell({ r: r0, c: 6 })] = { t: 'n', f: ref + '!' + ttCol + tr, z: MONEY };
          ws2[X.utils.encode_cell({ r: r0, c: 7 })] = { t: 'n', f: ref + '!' + payCol + tr, z: MONEY };
        });
        var firstR = monthHeader + 2, lastR = monthHeader + 1 + groups.length;
        ws2[X.utils.encode_cell({ r: monthTotalRow, c: 6 })] = { t: 'n', f: 'SUM(G' + firstR + ':G' + lastR + ')', z: MONEY };
        ws2[X.utils.encode_cell({ r: monthTotalRow, c: 7 })] = { t: 'n', f: 'SUM(H' + firstR + ':H' + lastR + ')', z: MONEY };
        var range = X.utils.decode_range(ws2['!ref'] || 'A1');
        range.e.c = Math.max(range.e.c, 8);
        ws2['!ref'] = X.utils.encode_range(range);
      }
      ws2['!cols'] = A ? [{ wch: 34 }, { wch: 9 }, { wch: 9 }, { wch: 9 }, { wch: 12 }, { wch: 10 }, { wch: 12 }] : [{ wch: 34 }, { wch: 9 }, { wch: 12 }, { wch: 9 }, { wch: 11 }, { wch: 10 }, { wch: 16 }, { wch: 14 }];
      if (ws2['!ref']) ws2['!autofilter'] = { ref: 'A' + (monthHeader + 1) + ':' + (A ? 'G' : 'H') + (monthHeader + 1 + mGroups.length) };
      X.utils.book_append_sheet(wb, ws2, 'Summary');
      return wb;
    }
    function writeWorkbook(X, wb) {
      return freezeXlsxHeaders(X.write(wb, { bookType: 'xlsx', type: 'array', compression: false }));
    }
    function fileName(f) {
      var bits = ['load-tickets', f.month === 'all' ? ('all-months-' + (f.year || year0())) : f.month];
      if (f.unit) bits.push(unitLabel(f.unit)); if (f.driver) bits.push(driverLabel(f.driver)); if (!admin()) bits.push(me().name);
      if (f.customer) bits.push(f.customer);
      if (f.rv) bits.push(f.rv === 'all' ? 'combined' : opName(f.rv) + '-lease-op');
      return bits.join('-').replace(/[^\w.-]+/g, '-').replace(/-+/g, '-').slice(0, 120) + '.xlsx';
    }
    C.acts['lt-open'] = function (el) { var id = el.getAttribute('data-lt'); if (id) C.go('#/load/' + id); };
    C.acts['lt-export'] = function () {
      var f = readFilter(C.parseHash().q), list = applyFilter(f);
      if (!list.length) return C.toast('No tickets in this filter to export.');
      loadXLSX().then(function (X) {
        var buf = writeWorkbook(X, buildWorkbook(X, list, f));
        C.download(fileName(f), buf, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        C.toast('Exported ' + list.length + ' ticket' + (list.length === 1 ? '' : 's') + ' to Excel.');
      }).catch(function (e) { C.toast(e.message || String(e)); });
    };
    // Nordic's invoice tabs are named by the truck alone (C850); a unit number like 01/C850 holds a '/', which Excel does not allow in a tab name
    function nordicTab(n) { return String(n || '').replace(/^\s*\d+\s*\/\s*/, ''); }
    // the customer cell as the Nordic workbook had it (e.g. "Absolute - Whitecap" is a site label under Whitecap); only imported history carries it
    function sheetCustomer(t) {
      var h = isHistory(t) ? S().get('load_ticket_import', t.id) : null, m = h && h.flags ? /CUSTOMER_CELL_TEXT:"([^"]+)"/.exec(h.flags) : null;
      return m ? m[1] : null;
    }
    // what the Billing report leaves out because the unit is reported separately (admin only): tickets of that month and any Nordic invoice on that unit
    function separateForReport(month) {
      var yr = month === 'all' ? String((readFilter(C.parseHash().q) || {}).year || year0()) : '';
      var sepT = splitTickets(all()).sep.filter(function (t) { return month === 'all' ? (!yr || String(workMonth(t)).slice(0, 4) === yr) : workMonth(t) === month; }), sepI = month === 'all' ? (S().list('nordic_invoices') || []).filter(function (r) { return !r.deleted && sepInvoice(r) && (!yr || String(r.work_month || '').slice(0, 4) === yr); }) : sepInvoiceRows(month); // all months of the chosen year
      if (!sepT.length && !sepI.length) return null;
      var x = sum(sepT), bits = [];
      if (sepT.length) bits.push(sepT.length + ' ticket' + (sepT.length === 1 ? '' : 's') + (x.amt ? ', ' + money(x.amt) + ' as priced in the app' : ''));
      if (sepI.length) bits.push('Nordic invoice' + (sepI.length === 1 ? ' ' : 's ') + invoiceRange(sepI) + ' (' + money(sumN(sepI, 'total_due_submitted') || 0) + ' total due)');
      return { n: sepT.length, note: sepTitle() + ': ' + bits.join('; ') + '. This is not in any figure in this report.' };
    }
    // Admin billing report FSC: each ticket's saved FSC (or the dated client card ratesFor already uses), once, on line-haul + wait.
    function clientFscForReport(month) {
      if (!admin()) return null;
      var f = readFilter(C.parseHash().q);
      var list = (f.rv ? all().filter(function (t) { return inRv(t, f.rv); }) : splitTickets(all()).main).filter(function (t) {
        var yr = month === 'all' ? String((f && f.year) || year0()) : '';
        return !t.deleted && t.status === 'approved' && (month === 'all' ? (!yr || String(workMonth(t)).slice(0, 4) === yr) : workMonth(t) === month);
      });
      var by = {}, total = 0, n = 0, noRate = {};
      list.forEach(function (t) {
        var a = amounts(t), base = r2((a.vol || 0) + (a.hr || 0) + (a.wait || 0));
        var fsc = a.fsc || 0, pct = a.rates && a.rates.fsc_type === 'percent' && a.rates.fsc_value != null ? +a.rates.fsc_value : null;
        if (!fsc && pct == null) noRate[t.customer || '(no customer)'] = 1;
        var name = (window.FleetNordic && FleetNordic.nordicCustomer ? FleetNordic.nordicCustomer(t.customer) : t.customer) || '(no customer)';
        var c = by[name] || (by[name] = { customer: name, tickets: 0, base: 0, fsc: 0, pctSet: {} });
        c.tickets++; c.base = r2(c.base + base); c.fsc = r2(c.fsc + fsc); if (pct != null) c.pctSet[r2(pct)] = 1;
        total = r2(total + fsc); n++;
      });
      var rows = Object.keys(by).map(function (k) { var c = by[k]; return { customer: c.customer, tickets: c.tickets, base: c.base, fsc: c.fsc, pcts: Object.keys(c.pctSet).map(Number).sort(function (a, b) { return a - b; }).map(function (p) { return p + '%'; }).join(', ') || '—' }; })
        .sort(function (a, b) { return b.fsc - a.fsc; });
      return { amount: total, tickets: n, byCustomer: rows, noRate: Object.keys(noRate).sort() };
    }
    function loadFilterLabels(f) {
      var out = [];
      if (f.unit) out.push('Unit ' + (nordicTab(unitLabel(f.unit)) || unitLabel(f.unit) || f.unit));
      if (f.driver) {
        var named = f.driver.indexOf('name:') === 0 ? f.driver.slice(5) : '';
        out.push('Driver ' + (named || driverLabel(f.driver)));
      }
      if (f.customer) out.push(f.customer);
      if (f.status) out.push('Status ' + (f.status === 'approved' ? 'Approved' : 'Submitted'));
      if (f.q) out.push('Search "' + f.q + '"');
      if (f.rv) out.push(rvLabel(f.rv));
      return out;
    }
    function nordicCtx() {
      var f = readFilter(C.parseHash().q), hist = historyForReport(), hm = hist && hist.months.filter(function (m) { return m.month === f.month; })[0];
      if (hist && f.month === 'all') hist = Object.assign({}, hist, { months: hist.months.filter(function (m) { return String(m.month).slice(0, 4) === String(f.year); }), detailMonths: (hist.detailMonths || []).filter(function (m) { return String(m).slice(0, 4) === String(f.year); }) });
      var monthPick = function (t) {
        if (f.month === 'all') return ticketInYear(t, f.year) || String(workMonth(t)).slice(0, 4) === String(f.year);
        return workMonth(t) === f.month || String(t.ticket_date || '').slice(0, 7) === f.month;
      };
      var ctx = {
        month: f.month,
        year: f.year,
        tickets: splitTickets(all()).main.filter(monthPick), // the Nordic invoice workbook never has a unit reported separately (C855) or a lease operator's unit
        reportTickets: (f.rv ? all().filter(function (t) { return inRv(t, f.rv); }) : splitTickets(all()).main).filter(monthPick), // Billing report follows Year / Month and the Report view
        separate: f.rv ? { n: 0, note: 'Report view: ' + rvLabel(f.rv) + (f.rv === 'all' ? ' – the company and every lease operator together (analytics only; the Nordic invoice is the company only).' : ' – only the loads on units this lease operator owns (' + opUnits(f.rv).map(function (u) { return u.unit_number; }).join(', ') + ').') } : separateForReport(f.month),
        customerOf: sheetCustomer,
        fscCalc: clientFscForReport,
        monthOf: workMonth, // imported tickets belong to the month of the Nordic invoice they were billed on
        ratesFor: ratesFor,
        amountsFor: amounts, // same per-ticket pricing as Loads totals
        dark: !!(document.documentElement && document.documentElement.getAttribute('data-theme') === 'dark'),
        unitNumber: function (id) { return nordicTab(C.unitNo(id)); },
        driverName: function (id, snap) { return driverLabel(id, snap); },
        idleUnits: liveUnits().filter(function (u) { return u.type === 'truck' && !u.report_separately && !ownerOp(u); }).map(function (u) { return nordicTab(u.unit_number); }),
        history: hist,
        // a past month that was imported starts at its own invoice numbers and never moves the "next invoice number" for the live month
        invoice_start: hm && hm.firstInvoice ? +hm.firstInvoice : undefined,
        brokerage_pct: hm && hm.brokerageRate != null ? +hm.brokerageRate : undefined,
        noSaveNext: !!(hm && hm.detail),
        toast: function (m) { C.toast(m); },
        download: function (n, b, t) { C.download(n, b, t); }
      };
      // With only a period selected, imported months keep their original Nordic invoice month.
      var labels = loadFilterLabels(f);
      if (!labels.length) return ctx;
      var shown = applyFilter(f), parts = splitTickets(shown, f);
      var company = splitTickets(all()).main, companySet = new Set(company);
      ctx.tickets = shown.filter(function (t) { return companySet.has(t); }); // Nordic invoice never includes lease / separate units
      ctx.reportTickets = parts.main;
      ctx.monthOf = function (t) { return String(t.ticket_date || '').slice(0, 7); }; // same date filter as the Loads page
      ctx.fscCalc = null;
      ctx.idleUnits = [];
      ctx.filters = { label: labels.join(' · '), status: f.status };
      if (f.rv) {
        ctx.separate = { n: 0, note: 'Report view: ' + rvLabel(f.rv) + (f.rv === 'all' ? ' – the company and every lease operator together (analytics only; the Nordic invoice is the company only).' : ' – only the loads on units this lease operator owns. The Nordic invoice never includes lease-operator units.') };
      } else if (parts.sep.length) {
        ctx.separate = { n: parts.sep.length, note: 'Not in any figure in this report: ' + parts.sep.length + ' filtered ticket' + (parts.sep.length === 1 ? '' : 's') + ' on ' + sepNames(parts.sep) + ' (reported separately).' };
      } else {
        ctx.separate = viewingSep(f) ? { n: 0, note: 'This unit is reported separately and is not part of the Nordic invoice.' } : { n: 0, note: '' };
      }
      return ctx;
    }
    C.acts['lt-nordic-export'] = function () {
      if (!admin()) return;
      if (!window.FleetNordic || !FleetNordic.runInvoiceExport) return C.toast('Nordic export did not load.');
      FleetNordic.runInvoiceExport(nordicCtx());
    };
    C.acts['lt-print'] = function () { window.print(); };
    C.acts['lt-csv'] = function () {
      if (!admin()) return;
      var f = readFilter(C.parseHash().q), list = splitTickets(applyFilter(f), f).main; // Company only: without the units reported separately
      if (!list.length) return C.toast('No tickets in this filter to export.');
      var cols = [['Date', function (t) { return t.ticket_date; }], ['Ticket #', function (t) { return t.ticket_number || ''; }], ['Unit', function (t) { return unitLabel(t.unit_id); }],
        ['Driver', function (t) { return driverLabel(t.driver_id, t.driver_name); }], ['Customer', function (t) { return t.customer || ''; }],
        ['Hours', function (t) { return t.hours; }], ['m³', function (t) { return t.volume_m3; }],
        ['Billed', function (t) { var b = billedAmt(t); return b == null ? '' : b.toFixed(2); }],
        ['FSC', function (t) { return hasMainRate(ratesFor(t)) ? amounts(t).fsc.toFixed(2) : ''; }],
        ['Total', function (t) { return hasMainRate(ratesFor(t)) ? amounts(t).total.toFixed(2) : ''; }]];
      var name = fileName(f).replace(/\.xlsx$/, '.csv');
      C.download(name, C.csv(list, cols), 'text/csv;charset=utf-8');
      C.toast('Exported ' + list.length + ' ticket' + (list.length === 1 ? '' : 's') + ' to CSV (' + rvLabel(f.rv) + ').');
    };
    // ---------- lease admin: loads and revenue on the units he owns (fleet_45) ----------
    // His phone only holds what the database lets him read: his own units and the loads on them (any driver). Revenue uses the rates Anarchy
    // locked when it approved each ticket (load_ticket_rates); a ticket not approved yet shows "no rate". No company rate card, no default rate.
    function leaseMe() { return C.isLeaseAdmin && C.isLeaseAdmin() ? me().id : null; }
    function leaseTicket(t, uid) {
      if (!t || t.deleted) return false;
      var u = t.unit_id ? S().get('units', t.unit_id) : null;
      if (u) return u.owner_id === uid;
      return !t.unit_id && (driverLeaseOp(t.driver_id) === uid || (C.DB.units || []).some(function (x) { return x.owner_id === uid && x.driver_id && x.driver_id === t.driver_id; }));
    }
    function leaseRates(t) {
      var o = t && t.id ? S().get('load_ticket_rates', t.id) : null;
      return o && !o.deleted && (o.source === 'approved' || o.source === 'override' || o.source === 'imported') ? pickRates(o, o.source) : null;
    }
    // revenue counts a load once it is approved; a load with a rate that is not approved yet shows what it would be
    function leaseAmt(t) { var r = leaseRates(t); return r ? amounts(t, r).total : null; }
    function leaseYearOf(q) { q = q || {}; return /^\d{4}-\d{2}$/.test(q.month || '') ? q.month.slice(0, 4) : (/^\d{4}$/.test(q.year || '') ? q.year : year0()); }
    function leaseRows(uid, month, year) {
      year = year || year0();
      return sortT(S().list('load_tickets').filter(function (t) { return leaseTicket(t, uid) && (month === 'all' ? ticketInYear(t, year) : String(t.ticket_date).slice(0, 7) === month); })).map(function (t) {
        var r = leaseRates(t), a = r ? amounts(t, r) : null, ap = t.status === 'approved'; return { t: t, amt: a && ap ? a.total : null, pending: a && !ap ? a.total : null, fsc: a ? a.fsc : null };
      });
    }
    function leaseSummary(month) {
      var uid = leaseMe(); if (!uid) return null;
      var rows = leaseRows(uid, month || month0());
      return { n: rows.length, m3: rows.reduce(function (n, r) { return n + (+r.t.volume_m3 || 0); }, 0), amt: rows.reduce(function (n, r) { return n + (r.amt || 0); }, 0), noRate: rows.filter(function (r) { return r.amt == null; }).length };
    }
    function leaseCols() {
      return [['Date', function (r) { return r.t.ticket_date; }], ['Ticket #', function (r) { return r.t.ticket_number || ''; }], ['Unit', function (r) { return unitLabel(r.t.unit_id); }],
        ['Driver', function (r) { return driverLabel(r.t.driver_id, r.t.driver_name); }], ['Customer', function (r) { return r.t.customer || ''; }],
        ['From', function (r) { return r.t.from_location || ''; }], ['To', function (r) { return r.t.to_location || ''; }], ['m3', function (r) { return r.t.volume_m3 == null ? null : +r.t.volume_m3; }],
        ['Hours', function (r) { return r.t.hours == null ? null : +r.t.hours; }], ['Status', function (r) { return r.t.status === 'approved' ? 'Approved' : 'Submitted'; }],
        ['Revenue', function (r) { return r.amt != null ? r.amt : (r.pending != null ? 'not approved' : 'no rate'); }]];
    }
    function pageLease(q) {
      var uid = leaseMe(); if (!uid) return C.denied();
      var year = /^\d{4}-\d{2}$/.test(q.month || '') ? q.month.slice(0, 4) : (/^\d{4}$/.test(q.year || '') ? q.year : year0());
      var month = q.month === 'all' ? 'all' : (/^\d{4}-\d{2}$/.test(q.month || '') ? q.month : month0());
      if (month !== 'all' && month.slice(0, 4) !== year) month = year + month.slice(4);
      var rows = leaseRows(uid, month, year), units = opUnits(uid), tot = { n: rows.length, m3: 0, hours: 0, amt: 0 };
      rows.forEach(function (r) { tot.m3 += +r.t.volume_m3 || 0; tot.hours += +r.t.hours || 0; tot.amt += r.amt || 0; });
      var mq = function (m) { return '#/lease/loads?month=' + m + (m === 'all' ? '&year=' + year : ''); };
      var leasePeriod = month === 'all' ? ('All months of ' + year) : monthLabel(month);
      C.layout('My fleet loads', '<div class="page-head"><div><div class="eyebrow">Lease admin · ' + esc(units.map(function (u) { return u.unit_number; }).join(', ') || 'no units yet') + '</div><h1>Loads &amp; revenue <span class="muted">' + esc(leasePeriod) + '</span></h1></div>' +
        '<div class="actions"><a class="btn" href="#/lease/invoice?month=' + encodeURIComponent(month) + (month === 'all' ? '&year=' + encodeURIComponent(year) : '') + '" id="lease-invoice">' + icon('fileText') + ' Invoice</a><button class="btn sec" data-act="lease-export" id="lease-export">' + icon('download') + ' Export to Excel</button><button class="btn sec" data-act="lease-csv" id="lease-csv">' + icon('download') + ' CSV</button><button class="btn sec" data-act="lt-print" id="lease-print">' + icon('fileText') + ' Print</button></div></div>' +
        '<div class="print-only lt-print-head"><b>' + esc((C.leaseCompany ? C.leaseCompany(uid).company_name : opName(uid))) + ' · Loads &amp; revenue</b> · ' + esc(leasePeriod) + '</div>' +
        '<div class="card lt-month no-print"><a class="btn sm sec" href="' + mq(shiftMonth(month === 'all' ? (year + '-01') : month, -1)) + '" id="lease-prev">‹</a> ' +
        '<label>Year<select id="lease-year" data-lease-year>' + yearOpts().map(function (o) { return '<option value="' + o[0] + '"' + (o[0] === year ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select></label> ' +
        '<b>' + esc(leasePeriod) + '</b> <a class="btn sm sec" href="' + mq(shiftMonth(month === 'all' ? (year + '-12') : month, 1)) + '" id="lease-next">›</a> <a class="btn sm sec" href="' + mq('all') + '">All months</a></div>' +
        '<div class="stats lt-stats" id="lease-stats"><div class="stat s-units" id="lease-stat-tickets">' + icon('fileText', 'stat-ic') + '<b>' + tot.n + '</b>Tickets</div><div class="stat s-comp" id="lease-stat-m3">' + icon('flask', 'stat-ic') + '<b>' + n2(tot.m3) + '</b>m³ hauled</div>' +
        '<div class="stat s-mine">' + icon('clock', 'stat-ic') + '<b>' + n2(tot.hours) + '</b>Hours</div><div class="stat s-loads" id="lease-stat-rev">' + icon('chart', 'stat-ic') + '<b>' + money(tot.amt) + '</b>Revenue (approved)</div></div>' +
        '<div class="card table-wrap" id="lease-list"><table class="tbl"><thead><tr><th>Date</th><th>Ticket #</th><th>Unit</th><th>Driver</th><th class="hide-sm">Customer</th><th class="hide-sm">From → To</th><th class="num">m³</th><th class="num">Hours</th><th>Status</th><th class="num">Revenue</th><th class="no-print"></th></tr></thead><tbody>' +
        (rows.map(function (r) {
          return '<tr data-lease-t="' + esc(r.t.ticket_number || '') + '"><td>' + esc(r.t.ticket_date) + '</td><td>' + esc(r.t.ticket_number || '—') + '</td><td>' + esc(unitLabel(r.t.unit_id) || '(no truck)') + '</td><td>' + esc(driverLabel(r.t.driver_id, r.t.driver_name)) + '</td><td class="hide-sm">' + esc(r.t.customer || '') + '</td><td class="hide-sm">' + esc((r.t.from_location || '') + ' → ' + (r.t.to_location || '')) + '</td>' +
            '<td class="num">' + n2(+r.t.volume_m3 || 0) + '</td><td class="num">' + n2(+r.t.hours || 0) + '</td><td>' + statusPill(r.t) + '</td><td class="num">' + (r.amt != null ? money(r.amt) : r.pending != null ? '<span class="muted">' + money(r.pending) + ' · not approved</span>' : '<span class="muted">no rate</span>') + '</td>' +
            '<td class="no-print"><a class="btn sm sec" href="#/lease/load/' + r.t.id + '" data-lease-open="' + r.t.id + '">' + (r.t.status === 'approved' ? 'View' : 'Rate / approve') + '</a></td></tr>';
        }).join('') || '<tr><td colspan="11" class="muted">No loads on your units for this month.</td></tr>') +
        '</tbody><tfoot><tr><th colspan="6">Total</th><th class="num">' + n2(tot.m3) + '</th><th class="num">' + n2(tot.hours) + '</th><th></th><th class="num" id="lease-total">' + money(tot.amt) + '</th><th class="no-print"></th></tr></tfoot></table></div>' +
        '<p class="muted" id="lease-note">You set the rate on each load on your units and approve it; revenue counts once a load is approved. The office can see and undo every change. Loads on your units are not paid by Anarchy, so no driver % is worked out here. Anarchy\'s other units, company totals, rate cards and other drivers\' pay are not shown.</p>');
    }
    // one load on his unit: set the rate it is charged at, approve it, or take the approval back. The database only lets him do this on loads on his own units.
    function pageLeaseTicket(id) {
      var uid = leaseMe(); if (!uid) return C.denied();
      var t = S().get('load_tickets', id);
      if (!t || !leaseTicket(t, uid)) return C.layout('Load', '<div class="card" id="lease-blocked"><h1>Not part of your fleet</h1><p>That load is not on one of your units.</p><a class="btn" href="#/lease/loads">Loads &amp; revenue</a></div>');
      var cur = S().get('load_ticket_rates', id), r = cur && !cur.deleted ? cur : { basis: 'both', fsc_type: 'none' }, ap = t.status === 'approved', amt = leaseAmt(t);
      var dis = ap ? ' disabled' : '';
      var nf = function (l, n, x) { return C.field(l, n, x == null ? '' : x, { type: 'number', step: '0.01', extra: 'min="0" max="100000" inputmode="decimal"' + dis }); };
      C.layout('Load ' + (t.ticket_number || ''), '<div class="page-head"><div><div class="eyebrow"><a href="#/lease/loads?month=' + esc(String(t.ticket_date).slice(0, 7)) + '">Loads &amp; revenue</a></div><h1>Ticket ' + esc(t.ticket_number || '—') + ' ' + statusPill(t) + '</h1></div></div>' +
        '<div class="card" id="lease-ticket"><div class="grid"><div><b>Date</b><br>' + esc(t.ticket_date) + '</div><div><b>Unit</b><br>' + esc(unitLabel(t.unit_id) || '(no truck)') + '</div><div><b>Driver</b><br>' + esc(driverLabel(t.driver_id, t.driver_name)) + '</div><div><b>Customer</b><br>' + esc(t.customer || '—') + '</div>' +
        '<div><b>From → To</b><br>' + esc((t.from_location || '') + ' → ' + (t.to_location || '')) + '</div><div><b>m³ / hours / wait h / chain-ups</b><br>' + n2(+t.volume_m3 || 0) + ' / ' + n2(+t.hours || 0) + ' / ' + n2(+t.wait_hours || 0) + ' / ' + (+t.chain_ups || 0) + '</div></div></div>' +
        '<form data-form="lease-rate" data-id="' + id + '" class="card" id="lease-rate-form"><h2>Rate for this load</h2>' +
        (ap ? '<p class="muted">Approved' + (amt != null ? ': <b id="lease-ticket-amt">' + money(amt) + '</b>' : '') + '. To change the rate, mark the load not approved first. The office sees both steps.</p>' : '<p class="muted">Set what this load is charged at, then approve it. Revenue counts once a load is approved.' + (amt != null ? ' At this rate: <b id="lease-ticket-amt">' + money(amt) + '</b>.' : '') + '</p>') +
        '<div class="grid">' + C.select('Billing', 'basis', BASIS, r.basis || 'both').replace('<select', '<select' + dis) + nf('$ per m³', 'rate_m3', r.rate_m3) + nf('$ per hour', 'rate_hour', r.rate_hour) + nf('$ per wait hour', 'rate_wait', r.rate_wait) + nf('$ per chain-up', 'chainup_charge', r.chainup_charge) +
        C.select('Fuel surcharge', 'fsc_type', FSC_TYPES, r.fsc_type || 'none').replace('<select', '<select' + dis) + nf('Fuel surcharge value', 'fsc_value', r.fsc_value) + '</div>' +
        '<input type="hidden" name="go" value="">' +
        '<div class="actions">' + (ap ? '<button type="button" class="btn sec" data-act="lease-unapprove" data-id="' + id + '" id="lease-unapprove">Mark not approved</button>' :
          '<button class="btn sec" id="lease-save-rate">Save rate</button><button type="button" class="btn" data-act="lease-save-approve" id="lease-save-approve">' + icon('check') + ' Save rate &amp; approve</button>') + '<a class="btn sec" href="#/lease/loads?month=' + esc(String(t.ticket_date).slice(0, 7)) + '">Back</a></div></form>');
    }
    C.forms['lease-rate'] = function (f, d) {
      var uid = leaseMe(); if (!uid) return;
      var t = S().get('load_tickets', f.dataset.id); if (!t || !leaseTicket(t, uid) || t.status === 'approved') return;
      var row = { basis: ['m3', 'hourly'].indexOf(d.basis) >= 0 ? d.basis : 'both', rate_m3: C.num(d.rate_m3), rate_hour: C.num(d.rate_hour), rate_wait: C.num(d.rate_wait), chainup_charge: C.num(d.chainup_charge),
        fsc_type: ['percent', 'hour', 'm3'].indexOf(d.fsc_type) >= 0 ? d.fsc_type : 'none', fsc_value: C.num(d.fsc_value) };
      if ([row.rate_m3, row.rate_hour, row.rate_wait, row.chainup_charge, row.fsc_value].some(function (x) { return x != null && (x < 0 || x > 100000); })) return C.toast('Rates must be between 0 and 100000.');
      var approve = d.go === 'approve';
      if (approve && !hasMainRate(row)) return C.toast('Set the ' + (row.basis === 'hourly' ? '$ per hour' : row.basis === 'm3' ? '$ per m³' : '$ per m³ or $ per hour') + ' rate before approving.');
      if (C.needOnline()) return;
      var cur = S().get('load_ticket_rates', t.id), rej0 = (S().rejected() || []).length;
      S().save('load_ticket_rates', Object.assign({}, cur || {}, row, { id: t.id, source: 'override', lane_id: null, lane_from: null, lane_to: null, other_charges: (cur && cur.other_charges) || [], deleted: false }))
        .then(function () { return S().sync(); })   // the rate must reach the database before the approval does
        .then(function () { return approve ? S().save('load_tickets', Object.assign({}, t, { status: 'approved', approved_by: uid, approved_at: new Date().toISOString() })).then(function () { return S().sync(); }) : null; })
        .then(function () {
          var rj = (S().rejected() || []); if (rj.length > rej0) { C.flash('err', 'Could not save: ' + (rj[rj.length - 1].message || 'rejected')); return C.go('#/lease/load/' + t.id); }
          C.flash('ok', approve ? 'Rate saved and load approved.' : 'Rate saved.'); C.go(approve ? '#/lease/loads?month=' + String(t.ticket_date).slice(0, 7) : '#/lease/load/' + t.id);
        }).catch(function (e) { C.toast('Could not save: ' + (e && e.message || e)); });
    };
    C.acts['lease-save-approve'] = function () { var f = document.getElementById('lease-rate-form'); if (!f) return; f.elements.go.value = 'approve'; if (f.requestSubmit) f.requestSubmit(); else f.dispatchEvent(new Event('submit', { cancelable: true })); };
    C.acts['lease-unapprove'] = function (el) {
      var uid = leaseMe(), t = S().get('load_tickets', el.dataset.id); if (!uid || !t || !leaseTicket(t, uid) || C.needOnline()) return;
      var rej0 = (S().rejected() || []).length;
      S().save('load_tickets', Object.assign({}, t, { status: 'submitted', approved_by: null, approved_at: null })).then(function () { return S().sync(); }).then(function () {
        var rj = (S().rejected() || []); if (rj.length > rej0) C.flash('err', 'Could not change it: ' + (rj[rj.length - 1].message || 'rejected')); else C.flash('ok', 'Load marked not approved.');
        C.go('#/lease/load/' + t.id); C.render();
      });
    };
    C.acts['lease-export'] = function () {
      var uid = leaseMe(); if (!uid) return;
      var q = C.parseHash().q, month = q.month === 'all' ? 'all' : (/^\d{4}-\d{2}$/.test(q.month || '') ? q.month : month0()), rows = leaseRows(uid, month, leaseYearOf(q));
      if (!rows.length) return C.toast('No loads to export.');
      loadXLSX().then(function (X) {
        var cols = leaseCols(), aoa = [cols.map(function (c) { return c[0]; })].concat(rows.map(function (r) { return cols.map(function (c) { return c[1](r); }); }));
        aoa.push(['Total', '', '', '', '', '', '', rows.reduce(function (n, r) { return n + (+r.t.volume_m3 || 0); }, 0), rows.reduce(function (n, r) { return n + (+r.t.hours || 0); }, 0), '', r2(rows.reduce(function (n, r) { return n + (r.amt || 0); }, 0))]);
        var wb = X.utils.book_new(); X.utils.book_append_sheet(wb, X.utils.aoa_to_sheet(aoa), 'Loads');
        C.download(('lease-loads-' + opName(uid) + '-' + month).replace(/[^\w.-]+/g, '-') + '.xlsx', writeWorkbook(X, wb), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        C.toast('Exported ' + rows.length + ' load' + (rows.length === 1 ? '' : 's') + ' to Excel.');
      }).catch(function (e) { C.toast(e.message || String(e)); });
    };
    C.acts['lease-csv'] = function () {
      var uid = leaseMe(); if (!uid) return;
      var q = C.parseHash().q, month = q.month === 'all' ? 'all' : (/^\d{4}-\d{2}$/.test(q.month || '') ? q.month : month0()), rows = leaseRows(uid, month, leaseYearOf(q));
      if (!rows.length) return C.toast('No loads to export.');
      C.download(('lease-loads-' + opName(uid) + '-' + month).replace(/[^\w.-]+/g, '-') + '.csv', C.csv(rows, leaseCols()), 'text/csv;charset=utf-8');
      C.toast('Exported ' + rows.length + ' load' + (rows.length === 1 ? '' : 's') + ' to CSV.');
    };
    C.acts['lt-nordic-report'] = function () {
      if (!admin()) return;
      if (!window.FleetNordic || !FleetNordic.runReportExport) return C.toast('Nordic export did not load.');
      FleetNordic.runReportExport(nordicCtx());
    };

    // ---------- driver pay (line-haul = matching lane rate × m³ only; never FSC) ----------
    function paySetting(uid) {
      uid = uid || (me() && me().id);
      return (S().list('driver_pay_settings') || []).filter(function (r) { return r && !r.deleted && r.driver_id === uid; })[0] || null;
    }
    function payPercent(uid) {
      var row = paySetting(uid);
      return row && row.pay_percent != null && row.pay_percent !== '' ? +row.pay_percent : null;
    }
    // ---- pay type + "can see rates" (set by the office on Users → Edit; the employee can only read their own row) ----
    // No row = today's behaviour: rates visible, % contract.
    function accessRow(uid, any) {
      uid = uid || (me() && me().id);
      var all = (S().data && S().data.driver_pay_access) || {};
      return Object.keys(all).map(function (k) { return all[k]; }).filter(function (r) { return r && r.driver_id === uid && (any || !r.deleted); })[0] || null;
    }
    function payType(uid) { var a = accessRow(uid); return a && a.pay_type === 'hourly' ? 'hourly' : 'percent'; }
    function hourlyWage(uid) { var a = accessRow(uid); return a && a.hourly_wage != null && a.hourly_wage !== '' ? +a.hourly_wage : null; }
    function ratesOn() {
      if (C.isAdmin && C.isAdmin()) return true;
      var a = accessRow(me() && me().id);
      return !a || a.can_see_rates !== false;
    }
    function ratesOnFor(uid) { var a = accessRow(uid); return !a || a.can_see_rates !== false; }
    function payLabel(uid) {
      if (payType(uid) === 'hourly') { var w = hourlyWage(uid); return w == null ? 'Hourly (no wage)' : money(w) + '/h'; }
      var p = payPercent(uid); return p == null ? '—' : r2(p) + '%';
    }
    function payTypeName(uid) { return payType(uid) === 'hourly' ? 'Hourly' : '% contract'; }
    function savePayAccess(uid, o) {
      if (!(C.isAdmin && C.isAdmin())) return Promise.reject(new Error('Only the office can change pay type or rates access.'));
      var type = o.pay_type === 'hourly' ? 'hourly' : 'percent';
      var wage = o.hourly_wage === '' || o.hourly_wage == null ? null : +o.hourly_wage;
      if (wage != null && (isNaN(wage) || wage < 0 || wage > 1000)) return Promise.reject(new Error('Enter an hourly wage between $0 and $1,000.'));
      if (type === 'hourly' && wage == null) return Promise.reject(new Error('Enter the hourly wage ($ per hour) for an hourly employee.'));
      var on = !!o.can_see_rates, row = accessRow(uid, true);
      if (!row && on && type === 'percent' && wage == null) return Promise.resolve(null); // all defaults: no row needed
      row = Object.assign({}, row || { id: window.FleetSync.uuid(), driver_id: uid });
      row.can_see_rates = on; row.pay_type = type; row.hourly_wage = wage == null ? null : r2(wage); row.updated_by = me().id; row.deleted = false;
      return S().save('driver_pay_access', row);
    }
    function payCardRows() {
      var raw = S().list('customer_rates') || [];
      if (raw.length) return raw;
      if (!ratesOn()) return [];
      return S().list('driver_customer_pay_rates') || [];
    }
    function payCard(customer, day) {
      var key = rateCustKey(customer), rows = payCardRows();
      return (key && versionOn(byEff(rows.filter(function (r) { return !r.deleted && !r.is_default && rateCustKey(r.customer) === key; })), day))
        || rows.filter(function (r) { return !r.deleted && r.is_default; })[0]
        || null;
    }
    function qtyOf(v) {
      if (v == null || v === '') return null;
      var n = +v;
      return (n > 0) ? n : null;
    }
    function lineHaulFor(t) {
      if (!t) return null;
      var lane = matchLane(t);
      if (!lane || lane.basis === 'hourly' || lane.rate_m3 == null || lane.rate_m3 === '' || !(+lane.rate_m3 > 0)) return null;
      var vol = t.volume_m3 == null || t.volume_m3 === '' ? null : +t.volume_m3;
      if (vol == null || !(vol > 0)) return null;
      return { rate: +lane.rate_m3, volume: vol, amount: r2(+lane.rate_m3 * vol), lane: lane };
    }
    // Pay rates: office uses stored approved/override rows first, then the same live match as the ticket (ratesFor).
    // Drivers use sanitized lanes and the dated pay card. Never FSC, never other charges, never a default m³ rate.
    function payRateRow(t) {
      if (!t) return null;
      if (admin()) return ratesFor(t);
      var card = payCard(t.customer, t.ticket_date), lane = matchLane(t);
      if (lane) {
        var merged = mergeLane(card, lane, 'lane');
        if (card) { merged.rate_wait = card.rate_wait; merged.chainup_charge = card.chainup_charge; }
        return merged;
      }
      var ar = axleRow(t.customer, ticketAxles(t));
      if (ar) {
        return { src: 'customer', basis: ar.basis || 'both', rate_m3: null, rate_hour: ar.rate_hour != null && ar.rate_hour !== '' ? ar.rate_hour : (card && card.rate_hour), rate_wait: card && card.rate_wait, chainup_charge: card && card.chainup_charge };
      }
      if (!card) return null;
      return { src: 'customer', basis: 'both', rate_m3: null, rate_hour: card.rate_hour, rate_wait: card.rate_wait, chainup_charge: card.chainup_charge };
    }
    // Pay base = cube and/or hourly by basis, plus wait + chain-up. m³ never adds hourly; hourly never adds cube.
    function hourlyBaseFor(t) {
      var pb = payBaseFor(t);
      return pb && pb.parts && pb.parts.hourly && !pb.parts.cube ? pb : null;
    }
    function payBaseFor(t) {
      var r = payRateRow(t);
      if (!r) return null;
      var basis = r.basis || 'both', card = payCard(t && t.customer, t && t.ticket_date), parts = {};
      var vol = t && t.volume_m3 != null && t.volume_m3 !== '' ? +t.volume_m3 : null;
      if (basis !== 'hourly' && r.rate_m3 != null && r.rate_m3 !== '' && +r.rate_m3 > 0 && vol != null && vol > 0) {
        parts.cube = { qty: vol, rate: +r.rate_m3, amount: r2(+r.rate_m3 * vol) };
      }
      var hours = qtyOf(t && t.hours);
      var hourRate = r.rate_hour != null && r.rate_hour !== '' ? +r.rate_hour : null;
      if (basis !== 'm3' && hourRate != null && hourRate > 0 && hours != null) {
        parts.hourly = { qty: hours, rate: hourRate, amount: r2(hourRate * hours) };
      }
      if (!parts.cube && !parts.hourly) return null;
      function pick(k) {
        if (r[k] != null && r[k] !== '') return +r[k];
        if (card && card[k] != null && card[k] !== '') return +card[k];
        return null;
      }
      var waitRate = pick('rate_wait'), waitHrs = qtyOf(t.wait_hours);
      if (waitRate != null && waitHrs != null) parts.wait = { qty: waitHrs, rate: waitRate, amount: r2(waitRate * waitHrs) };
      var chainRate = pick('chainup_charge'), chains = qtyOf(t.chain_ups);
      if (chainRate != null && chains != null) parts.chain = { qty: chains, rate: chainRate, amount: r2(chainRate * chains) };
      var base = r2((parts.cube ? parts.cube.amount : 0) + (parts.hourly ? parts.hourly.amount : 0) + (parts.wait ? parts.wait.amount : 0) + (parts.chain ? parts.chain.amount : 0));
      var lh = parts.cube ? { rate: parts.cube.rate, volume: parts.cube.qty, amount: parts.cube.amount, lane: r.lane || matchLane(t) } : null;
      return { lineHaul: lh, parts: parts, base: base, lane: r.lane || matchLane(t), card: card };
    }
    // Hourly employees: paid hours (hours + wait hours on the ticket, wait is not inside hours) × the wage the office set. No company rates are used.
    function hourlyPayFor(t, uid) {
      var wage = hourlyWage(uid), h = qtyOf(t && t.hours) || 0, w = qtyOf(t && t.wait_hours) || 0, hrs = r2(h + w);
      return { hourly: true, matched: false, hours: h, waitHours: w, paidHours: hrs, wage: wage, pay: wage == null ? null : r2(hrs * wage),
        lineHaul: null, parts: null, base: null, percent: null, truck: null };
    }
    // Rates off (set by the office): the phone holds no lane rates, so a % contract driver's own pay per ticket
    // comes from the server (view driver_ticket_pay, own rows). Rates and load totals stay hidden; pay is shown.
    function hiddenRatePay(t, uid) {
      var row = t && t.id ? (S().list('driver_ticket_pay') || []).filter(function (r) { return r && r.id === t.id; })[0] : null;
      var pct = row && row.pay_percent != null && row.pay_percent !== '' ? +row.pay_percent : payPercent(uid);
      return { matched: !!(row && row.matched), ratesHidden: true, pending: !row, lineHaul: null, parts: null, base: null, percent: pct,
        pay: row && row.driver_pay != null && row.driver_pay !== '' ? +row.driver_pay : null, truck: null };
    }
    // Imported Nordic history is never priced here: no lane match, no pay %, no wage (they are today's, not the ones of the day).
    function historyPay(t, uid) {
      var h = qtyOf(t && t.hours) || 0, w = qtyOf(t && t.wait_hours) || 0;
      return { history: true, hourly: payType(uid) === 'hourly', matched: false, hours: h, waitHours: w, paidHours: r2(h + w), wage: null, pay: null, percent: null,
        lineHaul: null, parts: null, base: null, truck: null };
    }
    // fleet_50 (bug 347118c5): an hourly ticket whose hourly rate is saved on the ticket itself (special / locked hourly rates,
    // load_ticket_rates) is priced by the office, but a driver cannot read that table. When the phone's own lane match finds no
    // pay base, the driver's own pay worked out on the server (view driver_ticket_pay) is used for the driver's own tickets.
    // fleet_64: that view also carries pay_base and the cube / hourly / wait / chain amounts (nulled when rates are hidden).
    // No rates and no FSC. Only fills a gap: a ticket the phone already prices is unchanged.
    function ownTicketPay(t, uid) {
      if (!t || !t.id || !me() || uid !== me().id) return null;
      var row = (S().list('driver_ticket_pay') || []).filter(function (r) { return r && r.id === t.id; })[0];
      if (!row || !row.matched) return null;
      var pct = row.pay_percent != null && row.pay_percent !== '' ? +row.pay_percent : payPercent(uid);
      var num = function (v) { return v == null || v === '' ? null : +v; };
      var base = num(row.pay_base), cube = num(row.cube), hourly = num(row.hourly), wait = num(row.wait), chain = num(row.chain);
      var parts = null;
      if (base != null) {
        parts = {};
        if (cube != null) parts.cube = { amount: cube };
        if (hourly != null) parts.hourly = { amount: hourly };
        if (wait != null) parts.wait = { amount: wait };
        if (chain != null) parts.chain = { amount: chain };
      }
      var pay = row.driver_pay != null && row.driver_pay !== '' ? +row.driver_pay : null;
      return { matched: true, ownPay: true, lineHaul: null, parts: parts, base: base, percent: pct,
        pay: pay, truck: base != null && pay != null ? r2(base - pay) : null };
    }
    function payFor(t, uid) {
      uid = uid || (t && t.driver_id) || (me() && me().id);
      if (isHistory(t)) return historyPay(t, uid);
      if (unpaidUnit(t, uid)) return unpaidInfo(t, uid);
      if (payType(uid) === 'hourly') return hourlyPayFor(t, uid);
      if (!ratesOn() && me() && uid === me().id) return hiddenRatePay(t, uid);
      var base = payBaseFor(t);
      var pct = payPercent(uid);
      var own = ownTicketPay(t, uid);
      // Drivers cannot read load_ticket_rates. A no-lane ticket priced on the server (card fallback, axle, override, or approved)
      // uses that own-pay row so office / client rates stay hidden.
      if (!admin() && own && own.matched && t && !matchLane(t)) return own;
      if (!base) return own || { matched: false, lineHaul: null, parts: null, base: null, percent: pct, pay: null, truck: null };
      var pay = pct == null ? null : r2(base.base * pct / 100);
      return { matched: true, lineHaul: base.lineHaul, parts: base.parts, base: base.base, percent: pct, pay: pay, truck: pay == null ? null : r2(base.base - pay) };
    }
    function payPartLine(label, qty, unit, rate, amount, id) {
      var right = unit === 'chain'
        ? (n2(qty) + ' × ' + money(rate) + ' = ' + money(amount))
        : (unit === 'h'
          ? (n2(qty) + ' h × ' + money(rate) + '/h = ' + money(amount))
          : (n2(qty) + ' m³ × ' + money(rate) + '/m³ = ' + money(amount)));
      return '<div' + (id ? ' id="' + id + '"' : '') + '><span>' + esc(label) + '</span><b>' + right + '</b></div>';
    }
    function payBreakdownHtml(info, ids, opts) {
      ids = ids || {}; opts = opts || {};
      if (!info || !info.matched) return '';
      var p = info.parts, rows = '';
      if (p.cube) rows += payPartLine('Cube', p.cube.qty, 'm³', p.cube.rate, p.cube.amount, ids.cube);
      if (p.hourly) rows += payPartLine('Hourly', p.hourly.qty, 'h', p.hourly.rate, p.hourly.amount, ids.hourly);
      if (p.wait) rows += payPartLine('Wait', p.wait.qty, 'h', p.wait.rate, p.wait.amount, ids.wait);
      if (p.chain) rows += payPartLine('Chain-ups', p.chain.qty, 'chain', p.chain.rate, p.chain.amount, ids.chain);
      rows += '<div class="lt-pay-total"' + (ids.total ? ' id="' + ids.total + '"' : '') + '><span>' + (opts.noPay ? 'Load value' : 'Total') + '</span><b>' + money(info.base) + '</b></div>';
      if (opts.noPay) return '<div class="lt-pay-rows">' + rows + '</div>';
      var pctLbl = info.percent == null ? 'not set' : (r2(info.percent) + '%');
      rows += '<div' + (ids.pay ? ' id="' + ids.pay + '"' : '') + '><span>My pay (' + esc(pctLbl) + ')</span><b>' + (info.pay == null ? '—' : money(info.pay)) + '</b></div>';
      if (info.truck != null) rows += '<div><span>Truck share</span><b>' + money(info.truck) + '</b></div>';
      return '<div class="lt-pay-rows">' + rows + '</div>';
    }
    function payStatementLines(info) {
      var p = info.parts, bits = [];
      if (p.cube) bits.push('<span>Cube ' + n2(p.cube.qty) + ' m³ × ' + money(p.cube.rate) + '/m³ = <b>' + money(p.cube.amount) + '</b></span>');
      if (p.hourly) bits.push('<span>Hourly ' + n2(p.hourly.qty) + ' h × ' + money(p.hourly.rate) + '/h = <b>' + money(p.hourly.amount) + '</b></span>');
      if (p.wait) bits.push('<span>Wait ' + n2(p.wait.qty) + ' h × ' + money(p.wait.rate) + '/h = <b>' + money(p.wait.amount) + '</b></span>');
      if (p.chain) bits.push('<span>Chain-ups ' + n2(p.chain.qty) + ' × ' + money(p.chain.rate) + ' = <b>' + money(p.chain.amount) + '</b></span>');
      bits.push('<span>Total <b>' + money(info.base) + '</b></span>');
      bits.push('<span>My pay' + (info.percent != null ? ' (' + r2(info.percent) + '%)' : '') + ' <b>' + (info.pay != null ? money(info.pay) : '—') + '</b></span>');
      return bits.join('');
    }
    function ticketFromForm() {
      var f = document.getElementById('lt-form');
      if (!f || !f.elements) return null;
      var el = function (n) { return f.elements[n] ? f.elements[n].value : ''; };
      return { customer: el('customer'), from_location: el('from_location'), to_location: el('to_location'), volume_m3: el('volume_m3'), axles: el('axles'), hours: el('hours'), wait_hours: el('wait_hours'), chain_ups: el('chain_ups'), driver_id: el('driver_id') || (me() && me().id), unit_id: el('unit_id') };
    }
    function hourlyRowsHtml(h, ids) {
      ids = ids || {};
      function row(label, val, id, cls) { return '<div' + (cls ? ' class="' + cls + '"' : '') + (id ? ' id="' + id + '"' : '') + '><span>' + esc(label) + '</span><b>' + val + '</b></div>'; }
      return '<div class="lt-pay-rows">' +
        row('Hours', n2(h.hours) + ' h', ids.hours) + (h.waitHours ? row('Wait hours', n2(h.waitHours) + ' h', ids.wait) : '') +
        row('Paid hours', n2(h.paidHours) + ' h', ids.paid) + row('Hourly wage', h.wage == null ? 'not set' : money(h.wage) + '/h', ids.wage) +
        row('My pay', h.pay == null ? '—' : money(h.pay), ids.pay, 'lt-pay-total') + '</div>';
    }
    function hourlyPayHtml(t) {
      var uid = (t && t.driver_id) || (me() && me().id), h = hourlyPayFor(t || {}, uid);
      var body = hourlyRowsHtml(h, { hours: 'lt-pay-hrs', wait: 'lt-pay-waitrow', paid: 'lt-pay-paid', wage: 'lt-pay-wage', pay: 'lt-pay-mine' });
      body += h.wage == null ? '<p class="muted">Your hourly wage has not been set yet. Ask the office.</p>' : '<p class="muted">Pay is your hourly wage × the hours and wait hours on this ticket.</p>';
      var pb = ratesOn() ? payBaseFor(t || {}) : null;
      if (pb) body += '<div class="muted" style="margin-top:.5rem">Load value (company rates, not your pay)</div>' + payBreakdownHtml({ matched: true, parts: pb.parts, base: pb.base }, {}, { noPay: true });
      return body;
    }
    function driverPayHtml(t) {
      if (isHistory(t)) return '<p class="muted" id="lt-pay-history">Imported history. Pay is not worked out for past months loaded from the Nordic invoices.</p>';
      if (unpaidUnit(t, (t && t.driver_id) || (me() && me().id))) return '<p class="muted" id="lt-pay-unpaid"><b>' + esc(unpaidInfo(t, (t && t.driver_id) || (me() && me().id)).unit) + ' loads are not paid by Anarchy</b>, so there is no % pay on this ticket. It is still on your list and your reports.</p>';
      if (payType((t && t.driver_id) || (me() && me().id)) === 'hourly') return hourlyPayHtml(t);
      var info = payFor(t || {}, (t && t.driver_id) || (me() && me().id));
      var pct = info.percent;
      var pctLbl = pct == null ? 'not set' : (r2(pct) + '%');
      var body;
      if (info.ratesHidden) {
        if (info.pending) body = '<p class="muted" id="lt-pay-pending">Your pay for this ticket shows after it has synced.</p>';
        else if (!info.matched) body = '<div class="lt-pay-status" id="lt-pay-status">no rate</div>';
        else body = '<div class="lt-pay-rows"><div id="lt-pay-mine"><span>My pay (' + esc(pctLbl) + ')</span><b>' + (info.pay == null ? '—' : money(info.pay)) + '</b></div></div>' +
          '<p class="muted">Company rates are not shown for your account. Pay uses the saved pay %.</p>';
      } else if (info.ownPay) {
        body = '<div class="lt-pay-rows"><div id="lt-pay-mine"><span>My pay (' + esc(pctLbl) + ')</span><b>' + (info.pay == null ? '—' : money(info.pay)) + '</b></div></div>' +
          '<p class="muted">Hourly ticket priced by the office. Figures use the saved pay %.</p>';
      } else if (!info.matched) {
        body = '<div class="lt-pay-status" id="lt-pay-status">no rate</div>' +
          '<p class="muted">No matching lane rate for this customer, lane and volume. Cube is the lane rate × m³, and an hourly load needs an hourly lane rate — a default rate is never used.</p>';
      } else {
        body = payBreakdownHtml(info, { cube: 'lt-pay-linehaul', hourly: 'lt-pay-hourly', wait: 'lt-pay-wait', chain: 'lt-pay-chain', total: 'lt-pay-total', pay: 'lt-pay-mine' }) +
          '<p class="muted">Figures use the saved pay %.</p>';
      }
      if (pct == null) body += '<p class="muted">Set your pay % on Home or My pay. You can change it whenever.</p>';
      return body;
    }
    function driverPayBox(t) {
      if (admin()) return '';
      var hourly = payType(me() && me().id) === 'hourly';
      var title = hourly ? ' My pay (hourly)' : (ratesOn() ? ' Line-haul &amp; my pay' : ' My pay'); // rates off: pay only, no rates or load totals
      return '<div class="card lt-pay" id="lt-driver-pay"><div class="card-h"><b>' + icon('fileText') + title + '</b></div>' + driverPayHtml(t) + '</div>';
    }
    function paintDriverPay() {
      var box = document.getElementById('lt-driver-pay');
      if (!box) return;
      var head = box.querySelector('.card-h');
      var ft = ticketFromForm() || {};
      var hid = /^#\/load\/([0-9a-f-]{36})/i.exec(location.hash || ''); // fleet_50: the saved ticket's id, so its own server pay can be found
      if (!ft.id && hid) ft.id = hid[1];
      box.innerHTML = (head ? head.outerHTML : '') + driverPayHtml(ft);
    }
    function canEditPay(uid) {
      if (!uid || !me()) return false;
      if (C.isAdmin && C.isAdmin()) return true;
      return me().id === uid;
    }
    function payPctEditor(uid, opts) {
      opts = opts || {};
      var p = payPercent(uid);
      if (!canEditPay(uid)) {
        return '<p class="muted" id="lt-pay-pct-view">Pay %: ' + (p == null ? 'not set' : r2(p) + '%') + ' (office or the driver can change this).</p>';
      }
      var own = me() && me().id === uid;
      var label = own ? 'My pay %' : 'Driver pay %';
      return '<form data-form="driver-pay-pct" data-driver="' + uid + '" class="lt-pay-edit" id="lt-pay-pct-edit">' +
        '<label>' + esc(label) + ' <span class="hint">Share of cube + hourly + wait + chain-ups (when those are on the ticket). You can change this whenever.</span>' +
        '<input type="number" name="pay_percent" id="lt-pay-pct-input" min="0" max="100" step="0.01" inputmode="decimal" value="' + (p == null ? '' : p) + '" required></label>' +
        '<div class="actions"><button class="btn" id="lt-pay-pct-save">Save pay %</button></div></form>';
    }
    function savePayPercent(uid, pct) {
      pct = pct === '' || pct == null ? null : +pct;
      if (pct == null || isNaN(pct) || pct < 0 || pct > 100) return Promise.reject(new Error('Enter a pay % between 0 and 100.'));
      if (!canEditPay(uid)) return Promise.reject(new Error('You can only change your own pay %.'));
      var row = paySetting(uid) || { id: window.FleetSync.uuid(), driver_id: uid };
      row.pay_percent = r2(pct);
      row.updated_by = me().id;
      row.deleted = false;
      return S().save('driver_pay_settings', row);
    }
    function monthPay(uid, ym) {
      var s = monthPay0(uid, ym);
      s.allHistory = s.rows.length > 0 && s.rows.every(function (r) { return r.info && r.info.history; }); // a month of imported history only: no pay is worked out
      return s;
    }
    function monthPay0(uid, ym) {
      ym = ym || month0();
      var list = all().filter(function (t) { return t.driver_id === uid && String(t.ticket_date).slice(0, 7) === ym; });
      var rows = list.map(function (t) { return { t: t, info: payFor(t, uid) }; });
      if (payType(uid) === 'hourly') {
        var hh = 0, ww = 0, pp = 0, mm = 0;
        rows.forEach(function (r) { hh += r.info.hours; ww += r.info.waitHours; mm += +r.t.volume_m3 || 0; if (r.info.pay != null) pp += r.info.pay; });
        return { type: 'hourly', rates: ratesOn(), ym: ym, uid: uid, wage: hourlyWage(uid), percent: null, rows: rows, n: list.length, m3: r2(mm), hours: r2(hh), waitHours: r2(ww), paid: r2(hh + ww),
          pay: r2(pp), line: 0, cube: 0, hourly: 0, wait: 0, chain: 0, truck: 0 };
      }
      var line = 0, pay = 0, m3 = 0, n = list.length, cube = 0, hourly = 0, wait = 0, chain = 0, hours = 0, waitHours = 0;
      if (rows.some(function (r) { return r.info.ratesHidden; }) || (!ratesOn() && me() && uid === me().id)) {
        var pend = 0;
        rows.forEach(function (r) { m3 += +r.t.volume_m3 || 0; hours += +r.t.hours || 0; waitHours += +r.t.wait_hours || 0; if (r.info.pay != null) pay += r.info.pay; if (r.info.pending) pend++; });
        return { type: 'percent', rates: false, ym: ym, uid: uid, percent: payPercent(uid), rows: rows, n: n, m3: r2(m3), hours: r2(hours), waitHours: r2(waitHours), line: 0, cube: 0, hourly: 0, wait: 0, chain: 0, pay: r2(pay), truck: 0, pending: pend };
      }
      rows.forEach(function (r) {
        m3 += +r.t.volume_m3 || 0;
        hours += +r.t.hours || 0;
        waitHours += +r.t.wait_hours || 0;
        if (r.info.matched && r.info.ownPay) {
          if (r.info.base != null) { // fleet_64: server pay base and parts, still no rates on the phone
            line += r.info.base;
            cube += r.info.parts && r.info.parts.cube ? r.info.parts.cube.amount : 0;
            hourly += r.info.parts && r.info.parts.hourly ? r.info.parts.hourly.amount : 0;
            wait += r.info.parts && r.info.parts.wait ? r.info.parts.wait.amount : 0;
            chain += r.info.parts && r.info.parts.chain ? r.info.parts.chain.amount : 0;
          }
          if (r.info.pay != null) pay += r.info.pay; // fleet_50: own pay from the server; the office's rates are not on the phone
        } else if (r.info.matched) {
          line += r.info.base;
          cube += r.info.parts.cube ? r.info.parts.cube.amount : 0;
          hourly += r.info.parts.hourly ? r.info.parts.hourly.amount : 0;
          wait += r.info.parts.wait ? r.info.parts.wait.amount : 0;
          chain += r.info.parts.chain ? r.info.parts.chain.amount : 0;
          if (r.info.pay != null) pay += r.info.pay;
        }
      });
      var pctNow = payPercent(uid), lineR = r2(line);
      var payOut = (pctNow != null && lineR) ? r2(lineR * pctNow / 100) : r2(pay);
      return { type: 'percent', rates: ratesOn(), ym: ym, uid: uid, percent: pctNow, rows: rows, n: n, m3: r2(m3), hours: r2(hours), waitHours: r2(waitHours), line: lineR, cube: r2(cube), hourly: r2(hourly), wait: r2(wait), chain: r2(chain), pay: payOut, truck: r2(lineR - payOut),
        ownN: rows.filter(function (r) { return r.info.matched && r.info.ownPay; }).length };
    }
    function payMonthBreakdown(s) {
      if (!s || !s.line) return '';
      var rows = '';
      if (s.cube) rows += '<div><span>Cube</span><b id="lt-pay-home-cube">' + money(s.cube) + '</b></div>';
      if (s.hourly) rows += '<div><span>Hourly</span><b id="lt-pay-home-hourly">' + money(s.hourly) + '</b></div>';
      if (s.wait) rows += '<div><span>Wait</span><b id="lt-pay-home-wait">' + money(s.wait) + '</b></div>';
      if (s.chain) rows += '<div><span>Chain-ups</span><b id="lt-pay-home-chain">' + money(s.chain) + '</b></div>';
      rows += '<div class="lt-pay-total"><span>Total</span><b id="lt-pay-home-total">' + money(s.line) + '</b></div>';
      rows += '<div><span>My pay' + (s.percent != null ? ' (' + r2(s.percent) + '%)' : '') + '</span><b id="lt-pay-home-mine">' + (((s.line || s.ownN) && s.percent != null) ? money(s.pay) : '—') + '</b></div>';
      return '<div class="lt-pay-rows" id="lt-pay-month-breakdown">' + rows + '</div>';
    }
    function hourlyMonthRows(s) {
      return hourlyRowsHtml({ hours: s.hours, waitHours: s.waitHours, paidHours: s.paid, wage: s.wage, pay: s.wage == null ? null : s.pay },
        { hours: 'lt-pay-home-hours', wait: 'lt-pay-home-wait', paid: 'lt-pay-home-paid', wage: 'lt-pay-home-wage', pay: 'lt-pay-home-mine' });
    }
    // % contract: hours only, no rates. Shown on the Home pay card next to the dollar breakdown.
    function payMonthHours(s) {
      if (!s || s.type === 'hourly') return '';
      return '<div class="lt-pay-rows" id="lt-pay-month-hours"><div><span>Hours</span><b id="lt-pay-home-hours">' + n2(s.hours || 0) + '</b></div>' +
        '<div><span>Wait hours</span><b id="lt-pay-home-wait-hours">' + n2(s.waitHours || 0) + '</b></div></div>';
    }
    // The card under the Home tiles. Same markup as before for a % contract driver with rates on.
    function payHomeCardHtml(s, uid) {
      if (s.type === 'hourly') {
        return hourlyMonthRows(s) + '<p class="muted">Your pay is your hourly wage × the hours and wait hours on your tickets.</p>' +
          (s.wage == null ? '<p class="muted">Your hourly wage has not been set yet. Ask the office.</p>' : '');
      }
      if (!s.rates) {
        return '<div class="lt-pay-rows" id="lt-pay-month-breakdown"><div class="lt-pay-total"><span>My pay' + (s.percent != null ? ' (' + r2(s.percent) + '%)' : '') + '</span><b id="lt-pay-home-mine">' + (s.percent != null ? money(s.pay) : '—') + '</b></div></div>' +
          payMonthHours(s) +
          '<p class="muted" id="lt-pay-rates-off">Rates are turned off for your account, so company rates and load totals are not shown. Your loads, m³, pay % and pay still are.</p>' + payPctEditor(uid);
      }
      if (!s.line && s.ownN) return '<div class="lt-pay-rows" id="lt-pay-month-breakdown"><div class="lt-pay-total"><span>My pay' + (s.percent != null ? ' (' + r2(s.percent) + '%)' : '') + '</span><b id="lt-pay-home-mine">' + (s.percent != null ? money(s.pay) : '—') + '</b></div></div>' +
        payMonthHours(s) +
        '<p class="muted">Your pay is your % of the loads priced for you, including hourly tickets priced by the office.</p>' + payPctEditor(uid);
      return payPie(s.pay, s.truck) + payMonthBreakdown(s) + payMonthHours(s) +
        '<p class="muted">Your pay is your % of cube + hourly + wait + chain-ups that are on the ticket.</p>' + payPctEditor(uid);
    }
    function payPie(driverAmt, truckAmt) {
      var d = Math.max(0, +driverAmt || 0), t = Math.max(0, +truckAmt || 0), tot = d + t;
      var r = 48, cx = 52, cy = 52, w = 104;
      if (tot <= 0) {
        return '<div class="pay-pie" id="lt-pay-pie"><svg viewBox="0 0 ' + w + ' ' + w + '" width="' + w + '" height="' + w + '" aria-hidden="true"><circle cx="' + cx + '" cy="' + cy + '" r="' + r + '" fill="#e5e7eb"></circle></svg><div class="pay-pie-legend"><span>No line-haul this month</span></div></div>';
      }
      function slice(frac, color, start) {
        if (frac >= 0.9999) return '<circle cx="' + cx + '" cy="' + cy + '" r="' + r + '" fill="' + color + '"></circle>';
        if (frac <= 0.0001) return '';
        var a0 = start * 2 * Math.PI - Math.PI / 2, a1 = (start + frac) * 2 * Math.PI - Math.PI / 2;
        var x0 = cx + r * Math.cos(a0), y0 = cy + r * Math.sin(a0);
        var x1 = cx + r * Math.cos(a1), y1 = cy + r * Math.sin(a1);
        return '<path d="M ' + cx + ' ' + cy + ' L ' + x0 + ' ' + y0 + ' A ' + r + ' ' + r + ' 0 ' + (frac > 0.5 ? 1 : 0) + ' 1 ' + x1 + ' ' + y1 + ' Z" fill="' + color + '"></path>';
      }
      var fd = d / tot;
      return '<div class="pay-pie" id="lt-pay-pie"><svg viewBox="0 0 ' + w + ' ' + w + '" width="' + w + '" height="' + w + '" role="img" aria-label="Truck share versus driver share of this month\'s line-haul">' +
        slice(fd, '#16a34a', 0) + slice(1 - fd, '#1d4ed8', fd) + '</svg>' +
        '<div class="pay-pie-legend"><div><span class="swatch sw-drv"></span> Driver share ' + money(d) + ' (' + r2(fd * 100) + '%)</div>' +
        '<div><span class="swatch sw-trk"></span> Truck share ' + money(t) + ' (' + r2((1 - fd) * 100) + '%)</div></div></div>';
    }
    function payOverviewTiles(uid) {
      uid = uid || (me() && me().id);
      var s = monthPay(uid, month0());
      var href = '#/my-pay';
      var pctLbl = s.percent == null ? '—' : (r2(s.percent) + '%');
      if (s.type === 'hourly') {
        return { sum: s, tiles: [
          { id: 'tile-pay-loads', ic: 'fileText', cls: 's-loads', val: s.n, title: 'Loads this month', sub: monthLabel(s.ym), href: href },
          { id: 'tile-pay-hours', ic: 'clock', cls: 's-units', val: n2(s.paid) || '0', title: 'Hours this month', sub: 'Hours + wait hours on your tickets', href: href },
          { id: 'tile-pay-wage', ic: 'settings', cls: 's-window2', val: s.wage == null ? '—' : money(s.wage) + '/h', title: 'My hourly wage', sub: s.wage == null ? 'Not set yet' : 'Set by the office', href: href },
          { id: 'tile-pay-mine', ic: 'fileText', cls: 's-ok', val: s.wage == null ? '—' : money(s.pay), title: 'My pay', sub: 'Hours × hourly wage', href: href }
        ] };
      }
      if (!s.rates) {
        return { sum: s, tiles: [
          { id: 'tile-pay-loads', ic: 'fileText', cls: 's-loads', val: s.n, title: 'Loads this month', sub: monthLabel(s.ym), href: href },
          { id: 'tile-pay-m3', ic: 'fileText', cls: 's-units', val: n2(s.m3) || '0', title: 'm³ this month', sub: 'Volume on your tickets', href: href },
          { id: 'tile-pay-mine', ic: 'fileText', cls: 's-ok', val: s.percent != null ? money(s.pay) : '—', title: 'My pay', sub: s.percent == null ? 'Set your pay %' : (r2(s.percent) + '% of the load'), href: href },
          { id: 'tile-pay-pct', ic: 'settings', cls: 's-window2', val: pctLbl, title: 'My %', sub: 'Change this whenever', href: href }
        ] };
      }
      return {
        sum: s,
        tiles: [
          { id: 'tile-pay-loads', ic: 'fileText', cls: 's-loads', val: s.n, title: 'Loads this month', sub: monthLabel(s.ym), href: href },
          { id: 'tile-pay-m3', ic: 'fileText', cls: 's-units', val: n2(s.m3) || '0', title: 'm³ this month', sub: 'Volume on your tickets', href: href },
          { id: 'tile-pay-linehaul', ic: 'fileText', cls: 's-loads', val: s.line ? money(s.line) : '—', title: 'Pay base', sub: 'Cube + hourly + wait + chain-ups', href: href },
          { id: 'tile-pay-mine', ic: 'fileText', cls: 's-ok', val: ((s.line || s.ownN) && s.percent != null) ? money(s.pay) : '—', title: 'My pay', sub: s.percent == null ? 'Set your pay %' : (r2(s.percent) + '% of pay base'), href: href },
          { id: 'tile-pay-pct', ic: 'settings', cls: 's-window2', val: pctLbl, title: 'My %', sub: 'Change this whenever', href: href }
        ]
      };
    }
    // ---------- SAMPLE v84 (Chad, Dec 20): admin "Pay statement" button: printable driver pay statement for the whole month, 1st-15th or 16th-end ----------
    // Driver pay only, worked out exactly like My pay (payFor; imported Jan-Oct Nordic history like the "Earned this year" tile). FSC, client rates,
    // billed amounts and costs are never printed, so the statement is safe to hand to the driver. No data is changed.
    var STMT_PARTS = [['month', 'Whole month'], ['1-15', '1st – 15th'], ['16-end', '16th – end of month']];
    function stmtRange(ym, part) {
      var y = +ym.slice(0, 4), m = +ym.slice(5, 7), last = new Date(y, m, 0).getDate(), mn = monthLabel(ym).replace(/ \d{4}$/, '');
      if (part === '1-15') return { from: ym + '-01', to: ym + '-15', label: mn + ' 1–15, ' + y };
      if (part === '16-end') return { from: ym + '-16', to: ym + '-' + C.pad(last), label: mn + ' 16–' + last + ', ' + y };
      return { from: ym + '-01', to: ym + '-' + C.pad(last), label: monthLabel(ym) + ' (whole month)' };
    }
    function payPartOf(q) {
      var part = q && q.part;
      return STMT_PARTS.some(function (x) { return x[0] === part; }) ? part : 'month';
    }
    function payPageHash(base, ym, part) {
      var h = base + '?month=' + encodeURIComponent(ym);
      if (part && part !== 'month') h += '&part=' + encodeURIComponent(part);
      return h;
    }
    function payStatementPicker(uid, ym, base, part) {
      part = payPartOf({ part: part });
      return '<form data-form="lt-pay-stmt" data-driver="' + esc(uid) + '" data-month="' + esc(ym) + '" data-base="' + esc(base) + '" class="card" id="lt-pay-stmt-pick">' +
        '<b>Pay statement</b><p class="muted" style="margin:.25rem 0 .5rem">Printable statement of this driver\'s own pay for ' + esc(monthLabel(ym)) + ': the whole month, the 1st – 15th or the 16th – end of month. Changing Period also filters the adjustments list below. Shows only this driver\'s own pay, so it is safe to hand to the driver.</p>' +
        C.select('Period', 'part', STMT_PARTS, part) +
        '<div class="actions"><button class="btn" id="lt-pay-stmt-btn">🧾 Pay statement</button></div></form>';
    }
    function canSeePay(uid) { return (C.isAdmin && C.isAdmin()) || (me() && uid === me().id); }
    // imported Nordic history: same rule as the server's my_imported_ticket_pay (fleet_58) behind the driver's "Earned this year" tile.
    // Admins can read the saved workbook amounts; only the driver's own pay is shown.
    function importedStmtPay(t, uid) {
      if (payType(uid) === 'hourly') { var wage = hourlyWage(uid); return wage == null ? null : r2(((qtyOf(t.hours) || 0) + (qtyOf(t.wait_hours) || 0)) * wage); }
      var pct = payPercent(uid), i = S().get('load_ticket_import', t.id);
      if (!i || i.deleted || pct == null || i.line_amount == null || i.line_amount === '' || !(+i.line_amount > 0)) return null;
      return r2(((+i.line_amount || 0) + (+i.wait_amount || 0) + (+i.chain_up_amount || 0)) * pct / 100);
    }
    function stmtShortDate(d) { var x = new Date(+String(d).slice(0, 4), +String(d).slice(5, 7) - 1, +String(d).slice(8, 10)); return isNaN(x) ? String(d || '') : x.toLocaleDateString('en-CA', { month: 'short', day: 'numeric' }); }
    function stmtNum(v) { return v == null || v === '' || !(+v) ? '' : n2(v); }
    function pagePayStatement(q, uid) {
      if (!canSeePay(uid)) return C.denied();
      q = q || {};
      var ym = q.month && /^\d{4}-\d{2}$/.test(q.month) ? q.month : month0();
      var part = STMT_PARTS.some(function (x) { return x[0] === q.part; }) ? q.part : 'month';
      var rg = stmtRange(ym, part), u = null;
      (C.DB.users || []).forEach(function (x) { if (x.id === uid) u = x; });
      var name = (u && (u.name || u.email)) || 'driver';
      var hourly = payType(uid) === 'hourly', pct = payPercent(uid), wage = hourlyWage(uid);
      var list = all().filter(function (t) { var d = String(t.ticket_date || ''); return t.driver_id === uid && d >= rg.from && d <= rg.to; })
        .sort(function (a, b) { return String(a.ticket_date).localeCompare(String(b.ticket_date)) || String(a.ticket_number || '').localeCompare(String(b.ticket_number || '')); });
      var paid = [], unpriced = [], excluded = 0, exUnits = {}, periodBase = 0, periodOk = !hourly && pct != null;
      list.forEach(function (t) {
        var info = payFor(t, uid), pay = null, baseAmt = null;
        if (info.history) {
          if (isSepTicket(t)) { excluded++; exUnits[(sepUnitOf(t) || {}).unit_number || (driverLeaseOp(t.driver_id) ? opName(driverLeaseOp(t.driver_id)) + ' lease op' : '')] = 1; return; }
          pay = importedStmtPay(t, uid);
          var irow = S().get('load_ticket_import', t.id);
          if (!hourly && irow && !irow.deleted) baseAmt = (+irow.line_amount || 0) + (+irow.wait_amount || 0) + (+irow.chain_up_amount || 0);
        } else if (info.unpaid) { excluded++; exUnits[info.unit || ''] = 1; return; }
        else {
          pay = info.pending ? null : info.pay;
          if (!hourly && info.base != null) baseAmt = +info.base;
        }
        if (pay == null || pay === '') unpriced.push(t);
        else {
          if (baseAmt == null) periodOk = false; else periodBase += baseAmt;
          paid.push({ t: t, pay: +pay || 0 });
        }
      });
      var tot = { n: paid.length, m3: 0, hours: 0, wait: 0, chain: 0, pay: 0 };
      paid.forEach(function (r) { tot.m3 += +r.t.volume_m3 || 0; tot.hours += +r.t.hours || 0; tot.wait += +r.t.wait_hours || 0; tot.chain += +r.t.chain_ups || 0; tot.pay += r.pay; });
      periodBase = r2(periodBase);
      tot.pay = (!hourly && periodOk) ? r2(periodBase * pct / 100) : r2(tot.pay);
      var basis = hourly
        ? ('Hourly: ' + (wage == null ? 'hourly wage not set' : money(wage) + '/h') + ' × hours and wait hours on each ticket')
        : ((pct == null ? 'Pay % not set' : r2(pct) + '%') + ' of cube + hourly + wait + chain-ups on the ticket');
      var unitTxt = function (t) { var a = t.unit_id ? C.unitNo(t.unit_id) : '', b = t.trailer_id ? C.unitNo(t.trailer_id) : ''; return [a, b].filter(Boolean).join(' / ') || '—'; };
      var lane = function (t) { return (t.from_location || t.to_location) ? esc((t.from_location || '—') + ' → ' + (t.to_location || '—')) : '—'; };
      var st = C.DB.settings || {}, logo = C.logoSrc ? C.logoSrc() : '';
      var addr = String(st.company_address || '9716 62 Ave\nGrande Prairie, AB T8W 2J4').split(/\r?\n/).map(function (x) { return x.trim(); }).filter(Boolean);
      var back = payPageHash((me() && uid === me().id && !(C.isAdmin && C.isAdmin())) ? '#/my-pay' : ('#/driver-pay/' + uid), ym, part);
      var row = function (t, amt) {
        return '<tr><td class="ps-date">' + esc(stmtShortDate(t.ticket_date)) + '</td><td>' + esc(t.ticket_number || '') + '</td><td>' + esc(unitTxt(t)) + '</td><td>' + esc(t.customer || '') + '</td><td>' + lane(t) + '</td>' +
          '<td class="num">' + stmtNum(t.volume_m3) + '</td><td class="num">' + stmtNum(t.hours) + '</td><td class="num">' + stmtNum(t.wait_hours) + '</td><td class="num">' + stmtNum(t.chain_ups) + '</td><td class="num">' + amt + '</td></tr>';
      };
      var card = function (t, amt) {
        var q = []; if (+t.volume_m3) q.push(n2(t.volume_m3) + ' m³'); if (+t.hours) q.push(n2(t.hours) + ' h'); if (+t.wait_hours) q.push('wait ' + n2(t.wait_hours) + ' h'); if (+t.chain_ups) q.push(n2(t.chain_ups) + ' chain-up' + (+t.chain_ups === 1 ? '' : 's'));
        return '<div class="ps-card"><div class="ps-card-top"><b>' + esc(stmtShortDate(t.ticket_date)) + ' · #' + esc(t.ticket_number || '') + '</b><b class="ps-card-pay">' + amt + '</b></div>' +
          '<div>' + esc(t.customer || '—') + ' · ' + esc(unitTxt(t)) + '</div><div class="ps-card-lane">' + lane(t) + '</div>' + (q.length ? '<div class="ps-card-q">' + esc(q.join(' · ')) + '</div>' : '') + '</div>';
      };
      var cards = '<div class="ps-cards" id="pay-stmt-cards">' + (paid.length ? paid.map(function (r) { return card(r.t, money(r.pay)); }).join('') : '<p class="muted">No priced tickets in this period.</p>') +
        '<div class="ps-card ps-card-tot"><div class="ps-card-top"><b>Gross pay · ' + tot.n + ' ticket' + (tot.n === 1 ? '' : 's') + '</b><b class="ps-card-pay">' + money(tot.pay) + '</b></div>' +
        '<div class="ps-card-q">' + esc([(n2(tot.m3) || '0') + ' m³', (n2(tot.hours) || '0') + ' h', 'wait ' + (n2(tot.wait) || '0') + ' h', (tot.chain || '0') + ' chain-ups'].join(' · ')) + '</div></div></div>';
      var head = '<thead><tr><th>Date</th><th>Ticket #</th><th>Unit / trailer</th><th>Customer</th><th>From → to</th><th class="num">m³</th><th class="num">Hours</th><th class="num">Wait h</th><th class="num">Chain-ups</th><th class="num">Pay</th></tr></thead>';
      // v118: truck revenue (pre-FSC), % share, adjustments, GST 5% on the subtotal after adjustments, then total pay.
      // Fuel card amounts are stored GST-included; the statement shows stored / 1.05 so the total still equals share × 1.05 − full fuel.
      // Approved reimbursements stay after total pay and are never in the GST base. Pending billing discrepancies are not on this statement.
      var figs = stmtPayFigures(uid, ym, part, { tot: tot, periodBase: periodBase, periodOk: periodOk, hourly: hourly, pct: pct });
      var gstNo = String(st.gst_number || GST_NO_DEFAULT).trim();
      var paySummary = stmtSummaryHtml(figs, gstNo, part);
      var html = '<div class="print-page pay-stmt" id="pay-stmt"><div class="no-print actions"><button onclick="window.print()" id="pay-stmt-print">🖨 Print / Save as PDF</button><a class="btn sec" href="' + esc(back) + '">Back to pay</a></div>' +
        '<div class="print-head ps-head"><div class="ps-co">' + (logo ? '<img src="' + esc(logo) + '" alt="logo">' : '') + '<div><h1>' + esc(st.company_name || 'Anarchy Logistics Ltd') + '</h1>' + addr.map(function (x) { return '<div>' + esc(x) + '</div>'; }).join('') + '</div></div><div class="ps-doctitle">Driver pay<br>statement</div></div>' +
        
        '<div class="ps-meta"><div><span>Driver</span><b id="pay-stmt-driver">' + esc(name) + '</b></div><div><span>Period</span><b id="pay-stmt-period">' + esc(rg.label) + '</b></div>' +
        '<div class="ps-meta-wide"><span>Pay basis</span><b id="pay-stmt-basis">' + esc(basis) + '</b></div><div><span>Generated</span><b>' + esc(stmtShortDate(C.today()) + ', ' + String(C.today()).slice(0, 4)) + '</b></div></div>' +
        cards + '<div class="table-wrap ps-wide"><table class="print-items ps-tbl" id="pay-stmt-lines">' + head + '<tbody>' +
        (paid.length ? paid.map(function (r) { return row(r.t, money(r.pay)); }).join('') : '<tr><td colspan="10" class="muted">No priced tickets in this period.</td></tr>') +
        '</tbody><tbody class="ps-foot"><tr><th colspan="5">Gross pay · ' + tot.n + ' ticket' + (tot.n === 1 ? '' : 's') + '</th><th class="num">' + (n2(tot.m3) || '0') + '</th><th class="num">' + (n2(tot.hours) || '0') + '</th><th class="num">' + (n2(tot.wait) || '0') + '</th><th class="num">' + (tot.chain || '0') + '</th><th class="num" id="pay-stmt-total">' + money(tot.pay) + '</th></tr></tbody></table></div>' +
        '<div class="ps-summary-block" id="pay-stmt-summary">' + paySummary +
        
        (unpriced.length ? '<h3 class="ps-sub">Not priced yet (' + unpriced.length + ')</h3><p class="muted ps-note">These tickets are not in the total above.</p><div class="ps-cards">' + unpriced.map(function (t) { return card(t, '<span class="muted">not priced yet</span>'); }).join('') + '</div><div class="table-wrap ps-wide"><table class="print-items ps-tbl" id="pay-stmt-unpriced">' + head.replace('<th class="num">Pay</th>', '<th class="num"></th>') + '<tbody>' +
          unpriced.map(function (t) { return row(t, '<span class="muted">not priced yet</span>'); }).join('') + '</tbody></table></div>' : '') +
        (excluded ? '<p class="muted ps-note" id="pay-stmt-excluded">' + excluded + ' ' + esc(Object.keys(exUnits).filter(Boolean).join(', ') || 'separate-unit') + ' load' + (excluded === 1 ? '' : 's') + ' not paid by Anarchy ' + (excluded === 1 ? 'is' : 'are') + ' left off this statement.</p>' : '') +
        '<p class="muted print-foot">Driver pay only.</p></div></div>';
      var appEl = document.getElementById('app');
      C.layout('Pay statement — ' + name, '');
      // v86 fix (Chad, Dec 22): the statement replaces the whole #app, which is overflow:hidden, and drops #page-scroll (the app's only scrolling area),
      // so on a phone nothing could scroll. Put it back inside a #page-scroll wrapper so the statement scrolls like every other page.
      appEl.innerHTML = '<div class="page-scroll stmt-scroll" id="page-scroll">' + html + '</div>';
      try { document.title = 'Pay statement - ' + name + ' - ' + rg.label; } catch (e) { }
    }

    // ---------- v85 / v118: GST 5% on driver pay after adjustments ----------
    // Fuel card deductions are stored at the full Max Fuel amount including GST. Adjustments show fuel without GST (stored / 1.05).
    // Non-fuel adjustments show as entered. GST 5% is on the subtotal after adjustments. Reimbursements stay after total pay.
    function isFuelDed(r) { return String((r && r.type) || 'Fuel card') === 'Fuel card'; }
    function adjAmount(r) { var a = +((r && r.amount) || 0); return isFuelDed(r) ? r2(a / 1.05) : r2(a); }
    function stmtPayFigures(uid, ym, part, seed) {
      seed = seed || {};
      var hourly = seed.hourly != null ? seed.hourly : payType(uid) === 'hourly';
      var pct = seed.pct != null ? seed.pct : payPercent(uid);
      var tot = seed.tot, periodBase = seed.periodBase, periodOk = seed.periodOk;
      if (!tot) {
        var built = stmtPeriodPay(uid, ym, part);
        tot = built.tot; periodBase = built.periodBase; periodOk = built.periodOk; hourly = built.hourly; pct = built.pct;
      }
      var share = r2(tot.pay);
      var deds = stmtDeductions(uid, ym, part);
      var adjs = deds.map(function (x) { return { row: x, amount: adjAmount(x) }; });
      var adjTot = r2(adjs.reduce(function (a, x) { return a + x.amount; }, 0));
      var afterAdj = r2(share - adjTot);
      var gst = r2(afterAdj * GST_RATE);
      var totalPay = r2(afterAdj + gst);
      var reimbs = stmtReimbursements(uid, ym, part).filter(function (x) { return x.status === 'approved'; });
      var reimbTot = r2(reimbs.reduce(function (a, x) { return a + (+x.amount || 0); }, 0));
      return { hourly: hourly, pct: pct, revenue: (!hourly && periodOk) ? r2(periodBase) : null, share: share, deds: deds, adjs: adjs, adjTot: adjTot,
        afterAdj: afterAdj, gst: gst, totalPay: totalPay, reimbs: reimbs, reimbTot: reimbTot, net: r2(totalPay + reimbTot) };
    }
    function stmtPeriodPay(uid, ym, part) {
      var rg = stmtRange(ym, part);
      var hourly = payType(uid) === 'hourly', pct = payPercent(uid);
      var list = all().filter(function (t) { var d = String(t.ticket_date || ''); return t.driver_id === uid && d >= rg.from && d <= rg.to; });
      var paid = [], periodBase = 0, periodOk = !hourly && pct != null;
      list.forEach(function (t) {
        var info = payFor(t, uid), pay = null, baseAmt = null;
        if (info.history) {
          if (isSepTicket(t)) return;
          pay = importedStmtPay(t, uid);
          var irow = S().get('load_ticket_import', t.id);
          if (!hourly && irow && !irow.deleted) baseAmt = (+irow.line_amount || 0) + (+irow.wait_amount || 0) + (+irow.chain_up_amount || 0);
        } else if (info.unpaid) return;
        else {
          pay = info.pending ? null : info.pay;
          if (!hourly && info.base != null) baseAmt = +info.base;
        }
        if (pay == null || pay === '') return;
        if (baseAmt == null) periodOk = false; else periodBase += baseAmt;
        paid.push({ t: t, pay: +pay || 0 });
      });
      var tot = { n: paid.length, m3: 0, hours: 0, wait: 0, chain: 0, pay: 0 };
      paid.forEach(function (r) { tot.m3 += +r.t.volume_m3 || 0; tot.hours += +r.t.hours || 0; tot.wait += +r.t.wait_hours || 0; tot.chain += +r.t.chain_ups || 0; tot.pay += r.pay; });
      periodBase = r2(periodBase);
      tot.pay = (!hourly && periodOk) ? r2(periodBase * pct / 100) : r2(tot.pay);
      return { hourly: hourly, pct: pct, periodBase: periodBase, periodOk: periodOk, tot: tot };
    }
    function stmtSummaryHtml(figs, gstNo, part) {
      var pctLbl = figs.pct == null ? 'not set' : (r2(figs.pct) + '%');
      var dedLabel = function (x) { return esc(dedText(x)) + (part === 'month' ? ' <span class="muted">(' + esc(periodLabelOf(x.pay_period_start)) + ')</span>' : ''); };
      var reimbLabel = function (x) { return esc(x.description || 'Reimbursement') + (part === 'month' ? ' <span class="muted">(' + esc(periodLabelOf(x.pay_period_start)) + ')</span>' : ''); };
      return '<div class="ps-sum" id="pay-stmt-sum"><table class="ps-sum-tbl"><tbody>' +
        (figs.revenue != null ? '<tr><th>Total truck revenue (pre-FSC)</th><td class="num" id="pay-stmt-revenue">' + money(figs.revenue) + '</td></tr>' : '') +
        '<tr><th>' + (figs.hourly ? 'Pay' : ('Share (' + esc(pctLbl) + ')')) + '</th><td class="num" id="pay-stmt-gross">' + money(figs.share) + '</td></tr>' +
        (figs.adjs.length ? figs.adjs.map(function (x) { return '<tr class="ps-sum-ded"><th>Adjustments: ' + dedLabel(x.row) + '</th><td class="num" id="pay-stmt-adj-' + esc(x.row.id) + '">−' + money(x.amount) + '</td></tr>'; }).join('') +
          '<tr class="ps-sum-ded"><th>Adjustments subtotal</th><td class="num" id="pay-stmt-adjtotal">−' + money(figs.adjTot) + '</td></tr>'
          : '<tr class="ps-sum-ded"><th>Adjustments</th><td class="num muted" id="pay-stmt-adjtotal">none</td></tr>') +
        '<tr class="ps-sum-sub"><th>Subtotal after adjustments</th><td class="num" id="pay-stmt-subtotal">' + money(figs.afterAdj) + '</td></tr>' +
        '<tr><th>GST (5%) <span class="muted ps-gstno" id="pay-stmt-gstno">GST # ' + esc(gstNo || GST_NO_DEFAULT) + '</span></th><td class="num" id="pay-stmt-gst">' + money(figs.gst) + '</td></tr>' +
        '<tr class="ps-sum-sub"><th>Total pay</th><td class="num" id="pay-stmt-totalpay">' + money(figs.totalPay) + '</td></tr>' +
        (figs.reimbs.length ? figs.reimbs.map(function (x) { return '<tr class="ps-sum-reimb"><th>Reimbursements: ' + reimbLabel(x) + '</th><td class="num">+' + money(x.amount) + '</td></tr>'; }).join('') +
          (figs.reimbs.length > 1 ? '<tr class="ps-sum-reimb"><th>Total reimbursements</th><td class="num" id="pay-stmt-reimbtotal">+' + money(figs.reimbTot) + '</td></tr>' : '')
          : '<tr class="ps-sum-reimb"><th>Reimbursements</th><td class="num muted" id="pay-stmt-reimbtotal">none</td></tr>') +
        '</tbody></table></div>' +
        '<div class="ps-total-box"><span>Amount payable</span><b id="pay-stmt-net">' + money(figs.net) + '</b></div>';
    }
    function payPageSummaryCard(uid, ym, part) {
      var figs = stmtPayFigures(uid, ym, part);
      var gstNo = String((C.DB.settings || {}).gst_number || GST_NO_DEFAULT).trim();
      return '<div class="card pay-stmt" id="lt-pay-summary"><b>Pay statement totals</b>' +
        '<p class="muted" style="margin:.25rem 0 .5rem">Same totals as the printable statement for this period. Fuel card lines are shown without GST.</p>' +
        stmtSummaryHtml(figs, gstNo, part).replace(/pay-stmt-/g, 'pay-page-') + '</div>';
    }
    // pay_period_start is the 1st (1st-15th pay) or the 16th (16th-end pay); a whole-month statement takes both.
    // A fuel statement that arrives after pay is moved to the next pay period. Admin only (fleet_59 table is admin-only).
    var GST_RATE = 0.05, GST_NO_DEFAULT = '729736512 RT0001';
    function dedDay(p) { return String(p || '').slice(0, 10); }
    function periodStartOf(d) { d = String(d || C.today()); return d.slice(0, 7) + (+d.slice(8, 10) <= 15 ? '-01' : '-16'); }
    function nextPeriodStart(p) {
      p = dedDay(p); var y = +p.slice(0, 4), m = +p.slice(5, 7);
      if (+p.slice(8, 10) === 1) return p.slice(0, 7) + '-16';
      m++; if (m > 12) { m = 1; y++; }
      return y + '-' + C.pad(m) + '-01';
    }
    function prevPeriodStart(p) {
      p = dedDay(p); var y = +p.slice(0, 4), m = +p.slice(5, 7);
      if (+p.slice(8, 10) === 16) return p.slice(0, 7) + '-01';
      m--; if (m < 1) { m = 12; y--; }
      return y + '-' + C.pad(m) + '-16';
    }
    function periodLabelOf(p) {
      p = dedDay(p); var ym = p.slice(0, 7), y = +ym.slice(0, 4), m = +ym.slice(5, 7), last = new Date(y, m, 0).getDate(), mn = monthLabel(ym).replace(/ \d{4}$/, '');
      return +p.slice(8, 10) === 1 ? mn + ' 1–15, ' + y : mn + ' 16–' + last + ', ' + y;
    }
    function periodChoices(extra) {
      var cur = periodStartOf(C.today()), p = (+year0() - 1) + '-01-01', out = [];
      while (p < cur) { out.push(p); p = nextPeriodStart(p); }
      out.push(cur);
      p = nextPeriodStart(cur); out.push(p); out.push(nextPeriodStart(p));
      if (extra && out.indexOf(extra) < 0) { out.push(extra); out.sort(); }
      return out.map(function (x) { return [x, periodLabelOf(x) + (x === cur ? ' (current)' : '')]; });
    }
    function deductionsOf(uid) {
      return (S().list('driver_pay_deductions') || []).filter(function (r) { return r && !r.deleted && r.driver_id === uid; })
        .sort(function (a, b) { return dedDay(a.pay_period_start).localeCompare(dedDay(b.pay_period_start)) || String(a.created_at || '').localeCompare(String(b.created_at || '')); });
    }
    function stmtDeductions(uid, ym, part) {
      return deductionsOf(uid).filter(function (r) {
        var p = dedDay(r.pay_period_start);
        if (p.slice(0, 7) !== ym) return false;
        if (part === '1-15') return +p.slice(8, 10) === 1;
        if (part === '16-end') return +p.slice(8, 10) === 16;
        return true;
      });
    }
    // v94 fix (Chad, Dec 23: 'There is no drop down options. Put a couple in like fuel, repairs, miscellaneous'). Type was a text box
    // with a datalist holding only 'Fuel card', and Android showed no choices. It is now a real select with these three.
    var DED_TYPES = ['Fuel card', 'Repairs', 'Miscellaneous', 'Billing'];
    function dedTypeChoices(cur) {
      var l = DED_TYPES.slice();
      if (cur && l.indexOf(cur) < 0) l.push(cur); // an older deduction with another type keeps it unless the admin picks another
      return l.map(function (x) { return [x, x]; });
    }
    function dedText(r) { return (r.type || 'Fuel card') + (r.note ? ' – ' + r.note : ''); }
    function dedFields(r, period) {
      return '<div class="ded-fields">' + C.field('Amount ($)', 'amount', r && r.amount != null ? (+r.amount).toFixed(2) : '', { type: 'number', step: '0.01', required: true, extra: 'min="0.01" inputmode="decimal"' }) +
        C.select('Type', 'type', dedTypeChoices(r ? (r.type || 'Fuel card') : 'Fuel card'), r ? (r.type || 'Fuel card') : 'Fuel card') +
        C.field('Note', 'note', r ? (r.note || '') : '', { placeholder: 'optional' }) +
        C.select('Pay period', 'pay_period_start', periodChoices(period), period) + '</div>';
    }
    function dedDefaultPeriod(ym, part) {
      if (part === '16-end') return ym + '-16';
      if (part === '1-15') return ym + '-01';
      var cur = periodStartOf(C.today());
      return cur.slice(0, 7) === ym ? cur : ym + '-01';
    }
    function deductionsCard(uid, ym, part, readOnly) {
      part = payPartOf({ part: part });
      var list = stmtDeductions(uid, ym, part), cur = dedDefaultPeriod(ym, part);
      var periodTxt = part === '1-15' || part === '16-end' ? stmtRange(ym, part).label : monthLabel(ym);
      var rows = list.map(function (r) {
        var p = dedDay(r.pay_period_start);
        return '<li class="ded-item ded-in-month" data-ded="' + esc(r.id) + '" data-period="' + esc(p) + '"><div class="ded-top"><b>' + esc(dedText(r)) + '</b><b class="ded-amt">' + money(r.amount) + '</b></div>' +
          '<div class="muted">Pay period: ' + esc(periodLabelOf(p)) + '</div>' +
          (readOnly ? '' : '<div class="actions ded-acts"><button type="button" class="btn sm sec" data-act="ded-next" data-id="' + esc(r.id) + '">Move to next period (' + esc(periodLabelOf(nextPeriodStart(p))) + ')</button>' +
          '<button type="button" class="btn sm danger" data-act="ded-delete" data-id="' + esc(r.id) + '">Delete</button></div>' +
          '<details class="ded-edit"><summary>Edit</summary><form data-form="ded-edit" data-id="' + esc(r.id) + '">' + dedFields(r, p) + '<div class="actions"><button class="btn sm">Save</button></div></form></details>') + '</li>';
      }).join('');
      return '<div class="card" id="lt-deductions" data-month="' + esc(ym) + '" data-part="' + esc(part) + '"><b>Deductions (fuel card)</b>' +
        '<p class="muted" style="margin:.25rem 0 .5rem">Taken off this pay statement for ' + esc(periodTxt) + '. Full card amount, GST included.' + (readOnly ? '' : ' If the fuel statement comes in after pay, move the deduction to the next period.') + '</p>' +
        (list.length ? '<ul class="ded-list" id="ded-list">' + rows + '</ul>' : '<p class="muted" id="ded-none">No deductions for this pay period.</p>') +
        (readOnly ? '' : '<form data-form="ded-add" data-driver="' + esc(uid) + '" id="ded-add"><b>Add a deduction</b>' + dedFields(null, cur) + '<div class="actions"><button class="btn" id="ded-add-btn">Add deduction</button></div></form>') + '</div>';
    }
    function billingOf(uid) {
      return (S().list('pay_billing_discrepancies') || []).filter(function (r) { return r && !r.deleted && r.driver_id === uid; })
        .sort(function (a, b) { return dedDay(a.pay_period_start).localeCompare(dedDay(b.pay_period_start)) || String(a.created_at || '').localeCompare(String(b.created_at || '')); });
    }
    function stmtBillingPending(uid, ym, part) {
      return billingOf(uid).filter(function (r) {
        if (r.status !== 'pending') return false;
        var p = dedDay(r.pay_period_start);
        if (p.slice(0, 7) !== ym) return false;
        if (part === '1-15') return +p.slice(8, 10) === 1;
        if (part === '16-end') return +p.slice(8, 10) === 16;
        return true;
      });
    }
    function ticketPaidBase(t, uid) {
      var info = payFor(t, uid);
      if (info && info.base != null) return r2(info.base);
      return null;
    }
    function billingDeductAmount(uid, paidBase, approved) {
      var shortfall = r2((+paidBase || 0) - (+approved || 0));
      if (!(shortfall > 0)) return null;
      if (payType(uid) === 'hourly') return shortfall;
      var pct = payPercent(uid);
      if (pct == null) return null;
      return r2(shortfall * pct / 100);
    }
    function billingCard(uid, ym, part) {
      if (!(C.isAdmin && C.isAdmin()) || !admin()) return '';
      part = payPartOf({ part: part });
      var pending = stmtBillingPending(uid, ym, part);
      var pendingTot = r2(pending.reduce(function (a, x) { return a + (+x.deduct_amount || 0); }, 0));
      var rg = stmtRange(ym, part);
      var tickets = all().filter(function (t) { var d = String(t.ticket_date || ''); return t.driver_id === uid && d >= rg.from && d <= rg.to && !isHistory(t); })
        .sort(function (a, b) { return String(a.ticket_date).localeCompare(String(b.ticket_date)); });
      var ticketOpts = tickets.map(function (t) { return [t.id, (t.ticket_number || 'Ticket') + ' · ' + (t.ticket_date || '')]; });
      var rows = pending.map(function (r) {
        var t = S().get('load_tickets', r.ticket_id) || {};
        var p = dedDay(r.pay_period_start);
        return '<li class="ded-item" data-bill="' + esc(r.id) + '"><div class="ded-top"><b>Ticket #' + esc(t.ticket_number || '') + '</b><b class="ded-amt">' + money(r.deduct_amount) + '</b></div>' +
          '<div class="muted">Pending · pay period ' + esc(periodLabelOf(p)) + '</div>' +
          '<details class="ded-edit bill-detail"><summary>Ticket detail</summary>' +
          '<div class="bill-detail-body" id="bill-detail-' + esc(r.id) + '">' +
          '<div>Ticket #' + esc(t.ticket_number || '—') + ' · ' + esc(t.ticket_date || '') + '</div>' +
          '<div>Paid out on (pre-FSC): ' + money(r.paid_base) + '</div>' +
          '<div>Client approved billing (pre-FSC): ' + money(r.approved_billing) + '</div>' +
          '<div>Pay subject to approval: ' + money(r.deduct_amount) + '</div>' +
          (r.note ? '<div class="muted">' + esc(r.note) + '</div>' : '') +
          '</div></details>' +
          '<div class="actions ded-acts">' +
          '<button type="button" class="btn sm" data-act="bill-approve" data-id="' + esc(r.id) + '" data-period="' + esc(p) + '">Approve — this period</button>' +
          '<button type="button" class="btn sm sec" data-act="bill-approve" data-id="' + esc(r.id) + '" data-period="' + esc(nextPeriodStart(p)) + '">Approve — next period</button>' +
          '</div></li>';
      }).join('');
      var form = ticketOpts.length
        ? '<form data-form="bill-add" data-driver="' + esc(uid) + '" data-month="' + esc(ym) + '" data-part="' + esc(part) + '" id="bill-add"><b>Record client approved billing</b>' +
          '<p class="muted">If the client approved less than the ticket was paid out on, a pending line is added. It is not deducted until you approve it.</p>' +
          '<div class="ded-fields">' + C.select('Ticket', 'ticket_id', ticketOpts, ticketOpts[0][0]) +
          C.field('Client approved billing ($)', 'approved_billing', '', { type: 'number', step: '0.01', required: true, extra: 'min="0" inputmode="decimal"' }) +
          C.field('Note', 'note', '', { placeholder: 'optional' }) + '</div>' +
          '<div class="actions"><button class="btn" id="bill-add-btn">Save approved billing</button></div></form>'
        : '<p class="muted">No tickets in this period to compare.</p>';
      return '<div class="card" id="lt-billing-pending"><b>Billing adjustments (pending)</b>' +
        '<p class="muted" style="margin:.25rem 0 .5rem">Admin only. Shown here until you approve. Not on the printable statement, PDF, or the driver\'s pay page.</p>' +
        (pending.length
          ? '<div class="ded-top" id="bill-pending-total"><b>Pay subject to approval to deduct</b><b>' + money(pendingTot) + '</b></div><ul class="ded-list" id="bill-list">' + rows + '</ul>'
          : '<p class="muted" id="bill-none">No pending billing adjustments for this pay period.</p>') +
        form + '</div>';
    }
    function reimbursementsOf(uid) {
      return (S().list('driver_pay_reimbursements') || []).filter(function (r) { return r && !r.deleted && r.driver_id === uid; })
        .sort(function (a, b) { return dedDay(a.pay_period_start).localeCompare(dedDay(b.pay_period_start)) || String(a.receipt_date || '').localeCompare(String(b.receipt_date || '')); });
    }
    function stmtReimbursements(uid, ym, part) {
      return reimbursementsOf(uid).filter(function (r) {
        var p = dedDay(r.pay_period_start);
        if (p.slice(0, 7) !== ym) return false;
        if (part === '1-15') return +p.slice(8, 10) === 1;
        if (part === '16-end') return +p.slice(8, 10) === 16;
        return true;
      });
    }
    function reimbStatus(s) { return s === 'approved' ? 'Approved' : s === 'rejected' ? 'Rejected' : 'Pending'; }
    function receiptHtml(path) {
      if (!path) return '';
      if (/\.pdf$/i.test(path)) return '<a class="btn sm sec" data-file-link="' + esc(path) + '">📄 Receipt PDF</a>';
      return C.photoTag ? C.photoTag(path) : '';
    }
    function reimbursementsCard(uid, ym, part, admin) {
      part = payPartOf({ part: part });
      var list = stmtReimbursements(uid, ym, part);
      var periodTxt = part === '1-15' || part === '16-end' ? stmtRange(ym, part).label : monthLabel(ym);
      var rows = list.map(function (r) {
        var p = dedDay(r.pay_period_start);
        var acts = admin
          ? '<div class="actions ded-acts">' +
            (r.status !== 'approved' ? '<button type="button" class="btn sm" data-act="rmb-approve" data-id="' + esc(r.id) + '">Approve</button>' : '') +
            (r.status !== 'rejected' ? '<button type="button" class="btn sm sec" data-act="rmb-reject" data-id="' + esc(r.id) + '">Reject</button>' : '') +
            '<button type="button" class="btn sm sec" data-act="rmb-next" data-id="' + esc(r.id) + '">Move to next period (' + esc(periodLabelOf(nextPeriodStart(p))) + ')</button>' +
            '<button type="button" class="btn sm danger" data-act="rmb-delete" data-id="' + esc(r.id) + '">Delete</button></div>' +
            '<details class="ded-edit"><summary>Edit</summary><form data-form="rmb-edit" data-id="' + esc(r.id) + '"><div class="ded-fields">' +
            C.field('Date', 'receipt_date', r.receipt_date || '', { type: 'date', required: true }) +
            C.field('Description', 'description', r.description || '', { required: true }) +
            C.field('Amount ($)', 'amount', r.amount != null ? (+r.amount).toFixed(2) : '', { type: 'number', step: '0.01', required: true, extra: 'min="0.01" inputmode="decimal"' }) +
            C.select('Pay period', 'pay_period_start', periodChoices(p), p) +
            '</div><div class="actions"><button class="btn sm">Save</button></div></form></details>'
          : '';
        return '<li class="ded-item" data-rmb="' + esc(r.id) + '" data-status="' + esc(r.status || 'pending') + '"><div class="ded-top"><b>' + esc(r.description || 'Reimbursement') + '</b><b class="ded-amt">' + money(r.amount) + '</b></div>' +
          '<div class="muted">' + esc(r.receipt_date || '') + ' · ' + esc(reimbStatus(r.status)) + ' · Pay period: ' + esc(periodLabelOf(p)) + '</div>' +
          (r.receipt_path ? '<div class="photo-row">' + receiptHtml(r.receipt_path) + '</div>' : '') + acts + '</li>';
      }).join('');
      var add = admin ? '' : '<form data-form="rmb-add" data-driver="' + esc(uid) + '" id="rmb-add"><b>Add a reimbursement</b>' +
        '<p class="muted" id="rmb-add-lead">Amount as on the receipt, GST included. The office approves it before it is added after total pay. It is not part of GST or taxable pay.</p>' +
        '<div class="ded-fields">' + C.field('Date', 'receipt_date', C.today(), { type: 'date', required: true }) +
        C.field('Description', 'description', '', { required: true, placeholder: 'what it was for' }) +
        C.field('Amount ($)', 'amount', '', { type: 'number', step: '0.01', required: true, extra: 'min="0.01" inputmode="decimal"' }) + '</div>' +
        '<div class="photo-row"><label class="btn sm sec photo-btn">📷 Take photo<input type="file" accept="image/*" capture="environment" id="rmb-cam" hidden></label>' +
        '<label class="btn sm sec photo-btn">Upload photo or PDF<input type="file" accept="image/*,application/pdf" id="rmb-file" hidden></label></div>' +
        '<p class="muted" id="rmb-file-hint">Photo or PDF of the receipt.</p>' +
        '<div class="actions"><button class="btn" id="rmb-add-btn">Submit reimbursement</button></div></form>';
      return '<div class="card" id="lt-reimbursements" data-month="' + esc(ym) + '" data-part="' + esc(part) + '"><b>Reimbursements</b>' +
        '<p class="muted" style="margin:.25rem 0 .5rem">Receipts for ' + esc(periodTxt) + '. Approved amounts are added after total pay. They are not part of GST or taxable pay. Pending and rejected ones are not added.</p>' +
        (list.length ? '<ul class="ded-list" id="rmb-list">' + rows + '</ul>' : '<p class="muted" id="rmb-none">No reimbursements for this pay period.</p>') + add + '</div>';
    }
    function reimbAmount(v) { return dedAmount(v); }
    function saveReceiptFile(uid, id, file) {
      if (!file) return Promise.resolve(null);
      var pdf = /pdf$/i.test(file.type || '') || /\.pdf$/i.test(file.name || '');
      var path = 'reimbursements/' + uid + '/' + id + (pdf ? '.pdf' : '.jpg');
      var blobP = pdf ? Promise.resolve(file) : (C.compressImage ? C.compressImage(file) : Promise.resolve(file));
      return blobP.then(function (blob) { return S().putFile(path, blob); }).then(function () { return path; });
    }
    function dedAmount(v) { var n = +String(v == null ? '' : v).replace(/[$,\s]/g, ''); return isNaN(n) || n <= 0 ? null : r2(n); }
    function dedPeriod(v) { v = dedDay(v); return /^\d{4}-\d{2}-(01|16)$/.test(v) ? v : null; }
    C.forms['ded-add'] = function (f, d) {
      if (!(C.isAdmin && C.isAdmin())) return;
      var amt = dedAmount(d.amount), per = dedPeriod(d.pay_period_start);
      if (amt == null) return C.flash('err', 'Enter a deduction amount above $0.');
      if (!per) return C.flash('err', 'Pick a pay period.');
      S().save('driver_pay_deductions', { id: window.FleetSync.uuid(), driver_id: f.getAttribute('data-driver'), pay_period_start: per, amount: amt,
        type: String(d.type || '').trim() || 'Fuel card', note: String(d.note || '').trim() || null, created_by: me().id, deleted: false })
        .then(function () { C.flash('ok', 'Deduction added for ' + periodLabelOf(per) + '.'); C.render(); S().sync().catch(function () {}); }).catch(function (e) { C.flash('err', C.errText(e)); });
    };
    C.forms['ded-edit'] = function (f, d) {
      if (!(C.isAdmin && C.isAdmin())) return;
      var r = S().get('driver_pay_deductions', f.getAttribute('data-id')); if (!r) return;
      var amt = dedAmount(d.amount), per = dedPeriod(d.pay_period_start);
      if (amt == null) return C.flash('err', 'Enter a deduction amount above $0.');
      if (!per) return C.flash('err', 'Pick a pay period.');
      S().save('driver_pay_deductions', Object.assign({}, r, { amount: amt, type: String(d.type || '').trim() || 'Fuel card', note: String(d.note || '').trim() || null, pay_period_start: per }))
        .then(function () { C.flash('ok', 'Deduction saved for ' + periodLabelOf(per) + '.'); C.render(); S().sync().catch(function () {}); }).catch(function (e) { C.flash('err', C.errText(e)); });
    };
    C.acts['ded-next'] = function (el) {
      if (!(C.isAdmin && C.isAdmin())) return;
      var r = S().get('driver_pay_deductions', el.dataset.id); if (!r) return;
      var np = nextPeriodStart(r.pay_period_start);
      S().save('driver_pay_deductions', Object.assign({}, r, { pay_period_start: np }))
        .then(function () { C.flash('ok', 'Deduction moved to ' + periodLabelOf(np) + '.'); C.render(); S().sync().catch(function () {}); }).catch(function (e) { C.flash('err', C.errText(e)); });
    };
    C.acts['ded-delete'] = function (el) {
      if (!(C.isAdmin && C.isAdmin())) return;
      var r = S().get('driver_pay_deductions', el.dataset.id); if (!r) return;
      if (!window.confirm('Delete this deduction (' + dedText(r) + ', ' + money(r.amount) + ')?')) return;
      S().remove('driver_pay_deductions', r.id).then(function () { C.flash('ok', 'Deduction deleted.'); C.render(); S().sync().catch(function () {}); }).catch(function (e) { C.flash('err', C.errText(e)); });
    };
    C.forms['rmb-add'] = function (f, d) {
      var uid = f.getAttribute('data-driver');
      if (!(me() && uid === me().id) || (C.isAdmin && C.isAdmin())) return;
      var amt = reimbAmount(d.amount), day = C.dt(d.receipt_date), desc = String(d.description || '').trim();
      if (!day) return C.flash('err', 'Enter the receipt date.');
      if (!desc) return C.flash('err', 'Enter a description.');
      if (amt == null) return C.flash('err', 'Enter an amount above $0.');
      if (!RMB_FILE) return C.flash('err', 'Add a photo or PDF of the receipt.');
      var id = window.FleetSync.uuid(), file = RMB_FILE;
      saveReceiptFile(uid, id, file).then(function (path) {
        RMB_FILE = null;
        return S().save('driver_pay_reimbursements', { id: id, driver_id: uid, receipt_date: day, pay_period_start: periodStartOf(day),
          description: desc, amount: amt, receipt_path: path, status: 'pending', created_by: uid, deleted: false });
      }).then(function () { C.flash('ok', 'Reimbursement submitted for approval.'); C.render(); S().sync().catch(function () {}); }).catch(function (e) { C.flash('err', C.errText(e)); });
    };
    C.forms['rmb-edit'] = function (f, d) {
      if (!(C.isAdmin && C.isAdmin())) return;
      var r = S().get('driver_pay_reimbursements', f.getAttribute('data-id')); if (!r) return;
      var amt = reimbAmount(d.amount), day = C.dt(d.receipt_date), desc = String(d.description || '').trim(), per = dedPeriod(d.pay_period_start);
      if (!day) return C.flash('err', 'Enter the receipt date.');
      if (!desc) return C.flash('err', 'Enter a description.');
      if (amt == null) return C.flash('err', 'Enter an amount above $0.');
      if (!per) return C.flash('err', 'Pick a pay period.');
      S().save('driver_pay_reimbursements', Object.assign({}, r, { receipt_date: day, description: desc, amount: amt, pay_period_start: per }))
        .then(function () { C.flash('ok', 'Reimbursement saved.'); C.render(); S().sync().catch(function () {}); }).catch(function (e) { C.flash('err', C.errText(e)); });
    };
    C.acts['rmb-approve'] = function (el) {
      if (!(C.isAdmin && C.isAdmin())) return;
      var r = S().get('driver_pay_reimbursements', el.dataset.id); if (!r) return;
      S().save('driver_pay_reimbursements', Object.assign({}, r, { status: 'approved', reviewed_by: me().id, reviewed_at: new Date().toISOString() }))
        .then(function () { C.flash('ok', 'Reimbursement approved.'); C.render(); S().sync().catch(function () {}); }).catch(function (e) { C.flash('err', C.errText(e)); });
    };
    C.acts['rmb-reject'] = function (el) {
      if (!(C.isAdmin && C.isAdmin())) return;
      var r = S().get('driver_pay_reimbursements', el.dataset.id); if (!r) return;
      S().save('driver_pay_reimbursements', Object.assign({}, r, { status: 'rejected', reviewed_by: me().id, reviewed_at: new Date().toISOString() }))
        .then(function () { C.flash('ok', 'Reimbursement rejected.'); C.render(); S().sync().catch(function () {}); }).catch(function (e) { C.flash('err', C.errText(e)); });
    };
    C.acts['rmb-next'] = function (el) {
      if (!(C.isAdmin && C.isAdmin())) return;
      var r = S().get('driver_pay_reimbursements', el.dataset.id); if (!r) return;
      var np = nextPeriodStart(r.pay_period_start);
      S().save('driver_pay_reimbursements', Object.assign({}, r, { pay_period_start: np }))
        .then(function () { C.flash('ok', 'Reimbursement moved to ' + periodLabelOf(np) + '.'); C.render(); S().sync().catch(function () {}); }).catch(function (e) { C.flash('err', C.errText(e)); });
    };
    C.acts['rmb-delete'] = function (el) {
      if (!(C.isAdmin && C.isAdmin())) return;
      var r = S().get('driver_pay_reimbursements', el.dataset.id); if (!r) return;
      if (!window.confirm('Delete this reimbursement (' + (r.description || '') + ', ' + money(r.amount) + ')?')) return;
      S().remove('driver_pay_reimbursements', r.id).then(function () { C.flash('ok', 'Reimbursement deleted.'); C.render(); S().sync().catch(function () {}); }).catch(function (e) { C.flash('err', C.errText(e)); });
    };
    C.forms['bill-add'] = function (f, d) {
      if (!(C.isAdmin && C.isAdmin()) || !admin()) return;
      var uid = f.getAttribute('data-driver'), ym = f.getAttribute('data-month'), part = f.getAttribute('data-part') || 'month';
      var tid = String(d.ticket_id || ''), approved = d.approved_billing === '' || d.approved_billing == null ? null : r2(+String(d.approved_billing).replace(/[$,\s]/g, ''));
      var t = S().get('load_tickets', tid);
      if (!t || t.driver_id !== uid) return C.flash('err', 'Pick a ticket for this driver.');
      if (approved == null || isNaN(approved) || approved < 0) return C.flash('err', 'Enter the client approved billing amount.');
      var paid = ticketPaidBase(t, uid);
      if (paid == null) return C.flash('err', 'This ticket has no pay base yet.');
      if (!(approved < paid)) return C.flash('err', 'Approved billing is not lower than what the ticket was paid out on.');
      var deduct = billingDeductAmount(uid, paid, approved);
      if (deduct == null || !(deduct > 0)) return C.flash('err', 'Could not work out the pay to deduct. Check the driver pay %.');
      var per = periodStartOf(t.ticket_date);
      var existing = billingOf(uid).filter(function (r) { return r.ticket_id === tid && r.status === 'pending'; })[0];
      var row = existing ? Object.assign({}, existing) : { id: window.FleetSync.uuid(), driver_id: uid, ticket_id: tid, created_by: me().id, deleted: false };
      row.pay_period_start = per; row.paid_base = paid; row.approved_billing = approved; row.deduct_amount = deduct;
      row.status = 'pending'; row.note = String(d.note || '').trim() || null; row.deduction_id = null;
      S().save('pay_billing_discrepancies', row)
        .then(function () { C.flash('ok', 'Pending billing adjustment saved. It is not deducted until you approve it.'); C.render(); S().sync().catch(function () {}); }).catch(function (e) { C.flash('err', C.errText(e)); });
    };
    C.acts['bill-approve'] = function (el) {
      if (!(C.isAdmin && C.isAdmin()) || !admin()) return;
      var r = S().get('pay_billing_discrepancies', el.dataset.id); if (!r || r.status !== 'pending') return;
      var per = dedPeriod(el.dataset.period) || dedDay(r.pay_period_start);
      var t = S().get('load_tickets', r.ticket_id) || {};
      var dedId = window.FleetSync.uuid();
      S().save('driver_pay_deductions', { id: dedId, driver_id: r.driver_id, pay_period_start: per, amount: r2(r.deduct_amount),
        type: 'Billing', note: 'Ticket #' + (t.ticket_number || '') + ' billing adjustment', created_by: me().id, deleted: false })
        .then(function () {
          return S().save('pay_billing_discrepancies', Object.assign({}, r, { status: 'approved', deduction_id: dedId, pay_period_start: per, reviewed_by: me().id, reviewed_at: new Date().toISOString() }));
        })
        .then(function () { C.flash('ok', 'Billing adjustment approved and deducted for ' + periodLabelOf(per) + '.'); C.render(); S().sync().catch(function () {}); }).catch(function (e) { C.flash('err', C.errText(e)); });
    };

    function pagePay(q, driverId) {
      var uid = driverId || (me() && me().id);
      var isOwn = me() && uid === me().id;
      if (!isOwn && !(C.isAdmin && C.isAdmin())) return C.denied();
      var users = C.DB.users || [];
      var u = null;
      users.forEach(function (x) { if (x.id === uid) u = x; });
      var ym = (q && q.month) || month0();
      if (!/^\d{4}-\d{2}$/.test(ym)) ym = month0();
      var seePay = canSeePay(uid);
      var part = seePay ? payPartOf(q) : 'month';
      var s = monthPay(uid, ym);
      var months = {};
      all().forEach(function (t) { if (t.driver_id === uid) { var m = String(t.ticket_date).slice(0, 7); if (/^\d{4}-\d{2}$/.test(m)) months[m] = 1; } });
      if (seePay) {
        deductionsOf(uid).forEach(function (r) { var m = dedDay(r.pay_period_start).slice(0, 7); if (/^\d{4}-\d{2}$/.test(m)) months[m] = 1; });
        reimbursementsOf(uid).forEach(function (r) { var m = dedDay(r.pay_period_start).slice(0, 7); if (/^\d{4}-\d{2}$/.test(m)) months[m] = 1; });
      }
      months[month0()] = 1; months[ym] = 1;
      var payYear = ym.slice(0, 4), years = {}; years[+year0()] = 1; years[+year0() - 1] = 1; years[+payYear] = 1;
      Object.keys(months).forEach(function (m) { years[+m.slice(0, 4)] = 1; });
      var payYearOpts = Object.keys(years).map(Number).sort(function (a, b) { return b - a; }).map(function (y) { return [String(y), String(y)]; });
      var monthOpts = monthOptsInYear(payYear, false);
      var title = isOwn ? 'My pay' : ('Pay — ' + ((u && (u.name || u.email)) || 'driver'));
      var base = isOwn ? '#/my-pay' : ('#/driver-pay/' + uid);
      var rows = s.rows.slice().sort(function (a, b) { return String(a.t.ticket_date).localeCompare(String(b.t.ticket_date)) || String(a.t.ticket_number || '').localeCompare(String(b.t.ticket_number || '')); });
      var table = '<div class="card" id="lt-pay-statement"><ul class="lt-pay-list">' +
        (rows.map(function (r) {
          var t = r.t, info = r.info;
          var lane = (t.from_location || t.to_location) ? esc((t.from_location || '—') + ' → ' + (t.to_location || '—')) : '';
          var amt = info.history ? '<div class="lt-pay-item-amt"><span class="muted lt-pay-hist">' + esc(qtyText(t)) + ' · imported history, pay not worked out</span></div>' : info.unpaid ? '<div class="lt-pay-item-amt"><span class="muted lt-pay-unpaid">' + esc(qtyText(t)) + ' · ' + esc(info.unit) + ' load, not paid by Anarchy · no pay line</span></div>' : s.type === 'hourly'
            ? ('<div class="lt-pay-item-amt"><span>Hours ' + n2(info.hours) + ' h' + (info.waitHours ? ' + wait ' + n2(info.waitHours) + ' h' : '') + ' = ' + n2(info.paidHours) + ' h × ' + (info.wage == null ? 'wage not set' : money(info.wage) + '/h') + ' = <b>' + (info.pay == null ? '—' : money(info.pay)) + '</b></span></div>')
            : !s.rates
              ? ('<div class="lt-pay-item-amt"><span>' + n2(t.volume_m3) + ' m³' + (+t.hours ? ' · ' + n2(t.hours) + ' h' : '') + (info.pending ? ' · pay shows after sync' : (!info.matched ? ' · <span class="lt-pay-status">no rate</span>' : ' · My pay <b>' + (info.pay == null ? '—' : money(info.pay)) + '</b>')) + '</span></div>')
              : info.matched && info.ownPay
                ? ('<div class="lt-pay-item-amt"><span>' + n2(t.hours) + ' h' + (+t.wait_hours ? ' + wait ' + n2(t.wait_hours) + ' h' : '') + ' · My pay <b>' + (info.pay == null ? '—' : money(info.pay)) + '</b></span></div>')
              : info.matched
                ? ('<div class="lt-pay-item-amt">' + payStatementLines(info) + '</div>')
                : '<div class="lt-pay-item-amt"><span class="lt-pay-status">no rate</span></div>';
          return '<li class="lt-pay-item"><a href="#/load/' + t.id + '"><b>' + esc(t.ticket_number || 'Ticket') + '</b> · ' + esc(t.ticket_date || '') + '</a>' +
            '<div class="muted">' + esc(t.customer || '') + (lane ? ' · ' + lane : '') + '</div>' + amt + '</li>';
        }).join('') || '<li class="muted">No tickets this month.</li>') +
        '</ul></div>' + (rows.some(function (r) { return r.info.unpaid; }) ? '<p class="muted" id="lt-pay-unpaid-note">' + esc(rows.filter(function (r) { return r.info.unpaid; })[0].info.unit) + ' loads are listed but not paid by Anarchy, so they are not in the pay total.</p>' : '');
      var totals = s.type === 'hourly'
        ? '<div class="lt-pay-totals" id="lt-pay-totals"><div><span>Tickets</span><b>' + s.n + '</b></div><div><span>m³</span><b>' + n2(s.m3) + '</b></div>' +
          '<div><span>Hours</span><b>' + n2(s.hours) + '</b></div><div><span>Wait hours</span><b>' + n2(s.waitHours) + '</b></div><div><span>Paid hours</span><b>' + n2(s.paid) + '</b></div>' +
          '<div><span>Hourly wage</span><b>' + (s.wage == null ? 'not set' : money(s.wage) + '/h') + '</b></div><div><span>Pay</span><b id="lt-pay-statement-pay">' + (s.wage == null || s.allHistory ? '—' : money(s.pay)) + '</b></div></div>'
        : !s.rates
        ? '<div class="lt-pay-totals" id="lt-pay-totals"><div><span>Tickets</span><b>' + s.n + '</b></div><div><span>m³</span><b>' + n2(s.m3) + '</b></div>' +
          '<div><span>Hours</span><b id="lt-pay-hours">' + n2(s.hours) + '</b></div><div><span>Wait hours</span><b id="lt-pay-wait-hours">' + n2(s.waitHours) + '</b></div>' +
          '<div><span>Pay (' + (s.percent == null ? 'not set' : r2(s.percent) + '%') + ')</span><b id="lt-pay-statement-pay">' + (s.percent == null || s.allHistory ? '—' : money(s.pay)) + '</b></div></div>'
        : '<div class="lt-pay-totals" id="lt-pay-totals"><div><span>Tickets</span><b>' + s.n + '</b></div><div><span>m³</span><b>' + n2(s.m3) + '</b></div>' +
        '<div><span>Hours</span><b id="lt-pay-hours">' + n2(s.hours) + '</b></div><div><span>Wait hours</span><b id="lt-pay-wait-hours">' + n2(s.waitHours) + '</b></div>' +
        (s.cube ? '<div><span>Cube</span><b>' + money(s.cube) + '</b></div>' : '') +
        (s.hourly ? '<div><span>Hourly</span><b>' + money(s.hourly) + '</b></div>' : '') +
        (s.wait ? '<div><span>Wait</span><b>' + money(s.wait) + '</b></div>' : '') +
        (s.chain ? '<div><span>Chain-ups</span><b>' + money(s.chain) + '</b></div>' : '') +
        '<div><span>Total</span><b>' + (s.line ? money(s.line) : '—') + '</b></div><div><span>Pay (' + (s.percent == null ? 'not set' : r2(s.percent) + '%') + ')</span><b>' + (((s.line || s.ownN) && s.percent != null) ? money(s.pay) : '—') + '</b></div></div>';
      var nopay = s.type === 'hourly' || !s.rates ? 0 : rows.filter(function (r) { return !r.info.matched && !r.info.history && !r.info.unpaid; }).length;
      if (nopay) totals += '<p class="muted" id="lt-pay-nomatch-note">' + nopay + ' ticket' + (nopay === 1 ? ' has' : 's have') + ' no rate yet and ' + (nopay === 1 ? 'is' : 'are') + ' not in the total. The others are.</p>';
      var lead = s.type === 'hourly'
        ? 'Monthly statement. The current month resets on the 1st (America/Edmonton). Pay is the hourly wage × the hours and wait hours on each ticket.'
        : !s.rates
          ? 'Monthly statement. The current month resets on the 1st (America/Edmonton). Rates are turned off for this account, so company rates and load totals are not shown. Your pay is.'
          : 'Monthly statement. The current month resets on the 1st (America/Edmonton). Pay is your % of cube (lane rate × m³) plus hourly, wait and chain-ups that are on the ticket.';
      C.layout(title, '<h1>' + esc(title) + '</h1>' +
        '<p class="page-lead">' + lead + '</p>' +
        '<form data-form="lt-pay-month" data-base="' + esc(base) + '" data-part="' + esc(part) + '" class="filters card">' + C.select('Year', 'year', payYearOpts, payYear) + C.select('Month', 'month', monthOpts, ym) + '<button>Show</button></form>' +
        (seePay ? payStatementPicker(uid, ym, base, part) : '') +
        (seePay ? payPageSummaryCard(uid, ym, part) : '') +
        (seePay ? deductionsCard(uid, ym, part, !(C.isAdmin && C.isAdmin())) : '') +
        (seePay && C.isAdmin && C.isAdmin() && admin() && /^#\/driver-pay\//.test(location.hash || '') ? billingCard(uid, ym, part) : '') +
        (seePay ? reimbursementsCard(uid, ym, part, !!(C.isAdmin && C.isAdmin())) : '') +
        (s.type === 'hourly' ? '' : payPctEditor(uid)) + totals + (s.type !== 'hourly' && s.rates && s.line ? payPie(s.pay, s.truck) : '') +
        (isOwn ? '<p class="lt-income-link"><a class="btn sec" href="#/my-income?year=' + esc(String(ym).slice(0, 4)) + '" id="lt-my-income-link">My income – ' + esc(String(ym).slice(0, 4)) + ' →</a></p>' : '') + table);
    }
    // Tap anywhere on a driver row (not on its Statement / Edit buttons) opens that driver's pay page.
    var payRowDown = null;
    document.addEventListener('pointerdown', function (e) { payRowDown = { x: e.clientX, y: e.clientY }; }, true);
    document.addEventListener('click', function (e) {
      var tr = e.target.closest && e.target.closest('#lt-pay-admin-list tr.pay-driver-row');
      if (!tr || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      if (e.target.closest('a,button,input,select,textarea,label')) return; // the name link and the Statement / Edit buttons act on their own
      if (payRowDown && (Math.abs(e.clientX - payRowDown.x) > 10 || Math.abs(e.clientY - payRowDown.y) > 10)) return; // a scroll / swipe, not a tap
      var sel = window.getSelection && window.getSelection();
      if (sel && String(sel).length && tr.contains(sel.anchorNode)) return; // selecting text
      var a = tr.querySelector('a.pay-driver-link');
      if (a) a.click();
    });
    function pagePayList(q) {
      if (!(C.isAdmin && C.isAdmin())) return C.denied();
      q = q || {};
      var ym = /^\d{4}-\d{2}$/.test(q.month || '') ? q.month : month0();
      var payYear = ym.slice(0, 4), years = {}; years[+year0()] = 1; years[+year0() - 1] = 1; years[+payYear] = 1;
      all().forEach(function (t) { var y = +String(t.ticket_date).slice(0, 4); if (y > 2000) years[y] = 1; });
      var payYearOpts = Object.keys(years).map(Number).sort(function (a, b) { return b - a; }).map(function (y) { return [String(y), String(y)]; });
      var users = (C.DB.users || []).slice().sort(function (a, b) { return String(a.name || a.email || '').localeCompare(String(b.name || b.email || '')); });
      var rows = users.map(function (u) {
        var s = monthPay(u.id, ym), hourly = s.type === 'hourly';
        var pct = payLabel(u.id);
        // The whole driver row opens that driver's pay page (#/driver-pay/<id>, default month).
        // data-drill: the pay page counts as one level deeper, so Back returns to this list.
        var href = '#/driver-pay/' + u.id + (ym === month0() ? '' : ('?month=' + ym)), nm = u.name || u.email || '';
        return '<tr class="pay-driver-row" data-href="' + href + '"><td><a class="pay-driver-link" href="' + href + '" data-drill="1" aria-label="' + esc(nm) + ' — open pay page">' + esc(nm) + ' <span class="pay-driver-chev" aria-hidden="true">›</span></a></td><td>' + esc(u.role) + '</td><td>' + esc(payTypeName(u.id)) + '</td><td>' + pct + '</td><td>' + (ratesOnFor(u.id) ? 'On' : '<b>Off</b>') + '</td><td>' + s.n + '</td><td>' + (!hourly && s.line ? money(s.line) : '—') + '</td><td>' + (hourly ? (s.wage == null ? '—' : money(s.pay)) : ((s.line && s.percent != null) ? money(s.pay) : '—')) + '</td><td><a class="btn sm sec" href="' + href + '" data-drill="1">Statement</a> <a class="btn sm sec" href="#/user/' + u.id + '">Edit</a></td></tr>';
      }).join('');
      C.layout('Driver pay', '<h1>Driver pay</h1><p class="page-lead">Pay is each driver\'s saved % of cube + hourly + wait + chain-ups on their tickets for ' + esc(monthLabel(ym)) + ', or hours × wage for hourly employees. Pay type, hourly wage and whether an employee can see rates are set under Users → Edit. % contract drivers can also set their own %.</p>' +
        '<form data-form="lt-pay-list-month" class="filters card" id="lt-pay-list-filter">' + C.select('Year', 'year', payYearOpts, payYear) + C.select('Month', 'month', monthOptsInYear(payYear, false), ym) + '<button>Show</button></form>' +
        '<div class="card table-wrap" id="lt-pay-admin-list"><table><thead><tr><th>Driver</th><th>Role</th><th>Pay type</th><th>Pay rate</th><th>Rates</th><th>Tickets</th><th>Line-haul</th><th>Pay</th><th></th></tr></thead><tbody>' +
        (rows || '<tr><td colspan="9" class="muted">No users.</td></tr>') + '</tbody></table></div>');
    }

    // ---------- tiles for home / dashboard ----------
    function monthTickets(uid) { var m = month0(); return all().filter(function (t) { return String(t.ticket_date).slice(0, 7) === m && (!uid || t.driver_id === uid); }); }
    function yearTickets(uid, year) { year = String(year || year0()); return all().filter(function (t) { return ticketInYear(t, year) && (!uid || t.driver_id === uid); }); }
    // the admin tile (no driver) leaves units reported separately out; a driver's own totals are never split
    function monthSum(uid) { var l = monthTickets(uid); return sum(uid ? l : splitTickets(l).main); }
    function yearSum(uid, year) { var l = yearTickets(uid, year); return sum(uid ? l : splitTickets(l).main); }
    function sepMonthSum() { return sum(splitTickets(monthTickets()).sep); }
    function adminTile() { var s = monthSum(); return '<a class="stat s-loads" href="#/loads?month=' + month0() + '" id="tile-loads">' + icon('fileText', 'stat-ic') + '<b>' + s.n + '</b>Load tickets this month · ' + n2(s.m3) + ' m³' + (s.amt ? ' · ' + money(s.amt) : '') + '</a>'; }
    // short text for the admin dashboard tile: what was left out of it because the unit is reported separately
    function sepTileText() {
      if (!admin() || !sepUnits().length) return '';
      var sp = splitTickets(monthTickets()); if (!sp.sep.length) return '';
      var x = sum(sp.sep);
      return sepNames(sp.sep) + ' separate: ' + x.n + (x.amt ? ' · $' + Math.round(x.amt).toLocaleString('en-CA') : '');
    }
    function driverCard() {
      var s = monthSum(me().id);
      return '<div class="card lt-mine" id="lt-mine"><div class="card-h"><b>' + icon('fileText') + ' My loads — ' + esc(monthLabel(month0())) + '</b><a href="#/loads">All my tickets →</a></div>' +
        '<div class="lt-mine-n"><span><b>' + s.n + '</b> tickets</span><span><b>' + n2(s.m3) + '</b> m³</span><span><b>' + n2(s.hours) + '</b> h</span><span><b>' + n2(s.wait) + '</b> wait h</span><span><b>' + s.chain + '</b> chain-ups</span></div>' +
        '<div class="actions"><a class="btn" href="#/load/new" id="lt-add-home">' + icon('plus') + ' Add load ticket</a></div></div>';
    }
    // ---------- My income (calendar year) ----------
    // A driver's own year-to-date pay, month by month. Jan–Oct imported Nordic history uses the pay amount already on
    // driver_ticket_pay (fleet_58: saved workbook line + wait + chain-up × the driver's %, no FSC). An imported row with no
    // pay amount is counted, never guessed. Nov onward uses the same per-ticket pay as My pay (payFor / driver_ticket_pay:
    // cube + hourly + wait + chain). Reimbursements and fuel-card deductions are listed separately and never added into
    // pay or the taxed total. Only the signed-in user's own tickets. No FSC, client rates, costs, or other drivers.
    var MON_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    function ownTickets(uid) { return S().list('load_tickets').filter(function (t) { return t.driver_id === uid && !t.deleted; }); }
    function incomeYears(uid) {
      var cur = +C.today().slice(0, 4), ys = {}; ys[cur] = 1; ys[cur - 1] = 1;
      ownTickets(uid).forEach(function (t) { var y = +String(t.ticket_date).slice(0, 4); if (y > 2000 && y <= cur) ys[y] = 1; });
      deductionsOf(uid).forEach(function (r) { var y = +dedDay(r.pay_period_start).slice(0, 4); if (y > 2000 && y <= cur) ys[y] = 1; });
      reimbursementsOf(uid).forEach(function (r) { var y = +dedDay(r.pay_period_start).slice(0, 4); if (y > 2000 && y <= cur) ys[y] = 1; });
      return Object.keys(ys).map(Number).sort(function (a, b) { return b - a; });
    }
    function yearIncome(uid, year) {
      uid = uid || (me() && me().id);
      var today = C.today(), curY = +today.slice(0, 4), curM = +today.slice(5, 7);
      year = +year || curY;
      var type = payType(uid), pct = payPercent(uid), wage = hourlyWage(uid);
      var list = ownTickets(uid).filter(function (t) { var d = String(t.ticket_date); return +d.slice(0, 4) === year && (year < curY || d <= today); });
      var months = [];
      for (var i = 1; i <= 12; i++) months.push({ m: i, ym: year + '-' + C.pad(i), future: year > curY || (year === curY && i > curM), n: 0, counted: 0, hours: 0, paidHours: 0, pay: 0, history: 0, nopay: 0, unpaid: 0, norate: 0, pending: 0 });
      list.forEach(function (t) {
        var mo = months[+String(t.ticket_date).slice(5, 7) - 1]; if (!mo) return;
        var h = qtyOf(t.hours) || 0, w = qtyOf(t.wait_hours) || 0;
        mo.n++;
        mo.hours += h; mo.paidHours += h + w;
        if (isHistory(t)) {
          mo.history++;
          if (isSepTicket(t)) { mo.unpaid++; return; }
          var hp = importedOwnPay(t);
          if (hp == null) { mo.nopay++; return; }
          mo.counted++; mo.pay += hp; return;
        }
        var info = payFor(t, uid);
        if (info.unpaid) { mo.unpaid++; return; }
        if (info.pending) { mo.pending++; return; }
        if (info.pay == null) { mo.norate++; return; }
        mo.counted++; mo.pay += info.pay;
      });
      var tot = { n: 0, counted: 0, hours: 0, paidHours: 0, pay: 0, history: 0, nopay: 0, unpaid: 0, norate: 0, pending: 0 };
      months.forEach(function (mo) {
        mo.hours = r2(mo.hours); mo.paidHours = r2(mo.paidHours); mo.pay = r2(mo.pay);
        Object.keys(tot).forEach(function (k) { tot[k] += mo[k]; });
      });
      tot.hours = r2(tot.hours); tot.paidHours = r2(tot.paidHours); tot.pay = r2(tot.pay);
      tot.gst = r2(tot.pay * GST_RATE);
      tot.taxed = r2(tot.pay + tot.gst);
      var ystr = String(year);
      var deds = deductionsOf(uid).filter(function (r) { return dedDay(r.pay_period_start).slice(0, 4) === ystr; });
      var reimbs = reimbursementsOf(uid).filter(function (r) { return dedDay(r.pay_period_start).slice(0, 4) === ystr; });
      tot.ded = r2(deds.reduce(function (a, r) { return a + (+r.amount || 0); }, 0));
      tot.reimb = r2(reimbs.filter(function (r) { return r.status === 'approved'; }).reduce(function (a, r) { return a + (+r.amount || 0); }, 0));
      tot.reimbPending = reimbs.filter(function (r) { return r.status === 'pending'; }).length;
      var unset = type === 'hourly' ? wage == null : pct == null;
      return { uid: uid, year: year, type: type, percent: pct, wage: wage, unset: unset, months: months, tot: tot, years: incomeYears(uid), deds: deds, reimbs: reimbs };
    }
    function incomeNote(mo) {
      var b = [];
      if (mo.nopay) b.push(mo.nopay + ' without pay');
      if (mo.norate) b.push(mo.norate + ' no rate');
      if (mo.pending) b.push(mo.pending + ' after sync');
      if (mo.unpaid) b.push(mo.unpaid + ' not paid by Anarchy');
      return b.join(', ');
    }
    function pageIncome(q) {
      var uid = me() && me().id; if (!uid) return;
      var years = incomeYears(uid), y = +((q && q.year) || 0);
      if (years.indexOf(y) < 0) y = years[0];
      var s = yearIncome(uid, y), hourly = s.type === 'hourly', t = s.tot, isCur = y === +C.today().slice(0, 4);
      var totalTxt = s.unset || (t.counted === 0 && t.n > 0) ? '—' : money(t.pay);
      var taxedTxt = totalTxt === '—' ? '—' : money(t.taxed);
      var gstTxt = totalTxt === '—' ? '—' : money(t.gst);
      var basis = hourly ? (s.wage == null ? 'Hourly (wage not set)' : 'Hourly · ' + money(s.wage) + '/h × hours + wait hours') : ('% contract' + (s.percent == null ? ' · pay % not set' : ' · ' + r2(s.percent) + '%'));
      var picker = '<form data-form="lt-income-year" class="filters card" id="lt-income-years">' + C.select('Year', 'year', s.years.map(function (v) { return [v, String(v)]; }), y) + '<button>Show</button></form>';
      var tiles = '<div class="lt-pay-totals lt-income-totals" id="lt-income-totals">' +
        '<div class="lt-income-big"><span>Pay · ' + y + (isCur ? ' so far' : '') + '</span><b id="lt-income-total">' + totalTxt + '</b><small class="muted" id="lt-income-basis">' + esc(basis) + '</small></div>' +
        '<div><span>GST (5%)</span><b id="lt-income-gst">' + gstTxt + '</b></div>' +
        '<div><span>Taxed total</span><b id="lt-income-taxed">' + taxedTxt + '</b></div>' +
        '<div><span>Tickets</span><b id="lt-income-n">' + t.n + '</b></div>' +
        '<div><span>In the total</span><b id="lt-income-counted">' + t.counted + '</b></div>' +
        '<div><span>' + (hourly ? 'Paid hours' : 'Hours') + '</span><b>' + n2(hourly ? t.paidHours : t.hours) + '</b></div>' +
        '</div>';
      var extra = '<div class="lt-pay-totals lt-income-extra" id="lt-income-extra">' +
        '<div><span>Reimbursements</span><b id="lt-income-reimb">' + money(t.reimb) + '</b><small class="muted">Approved only. Not in pay or the taxed total.</small></div>' +
        '<div><span>Fuel card deductions</span><b id="lt-income-ded">' + money(t.ded) + '</b><small class="muted">Shown separately. Not taken off the totals above.</small></div>' +
        '</div>';
      var rows = s.months.filter(function (mo) { return !mo.future; }).map(function (mo) {
        var note = incomeNote(mo);
        var payTxt = !mo.n || !mo.counted ? '<span class="muted">—</span>' : money(mo.pay);
        var hrs = hourly ? mo.paidHours : mo.hours;
        var name = MON_SHORT[mo.m - 1];
        return '<tr id="lt-income-m-' + mo.ym + '"' + (mo.n ? '' : ' class="lt-income-empty"') + '>' +
          '<td>' + (mo.n ? '<a href="#/my-pay?month=' + mo.ym + '">' + name + '</a>' : name) + '</td>' +
          '<td class="num">' + mo.n + '</td>' +
          '<td class="num">' + (hrs ? n2(hrs) : '<span class="muted">—</span>') + '</td>' +
          '<td class="num lt-income-pay">' + payTxt + (note ? '<div class="muted lt-income-note">' + esc(note) + '</div>' : '') + '</td></tr>';
      }).join('');
      var table = '<div class="card table-wrap" id="lt-income-months"><table><thead><tr><th>Month</th><th class="num">Tickets</th><th class="num">' + (hourly ? 'Paid hours' : 'Hours') + '</th><th class="num">My pay</th></tr></thead><tbody>' + rows +
        '</tbody><tfoot><tr><th>Total</th><th class="num">' + t.n + '</th><th class="num">' + n2(hourly ? t.paidHours : t.hours) + '</th><th class="num" id="lt-income-foot">' + totalTxt + '</th></tr></tfoot></table></div>';
      var notes = [];
      if (t.history) notes.push(t.history + ' ticket' + (t.history === 1 ? ' is' : 's are') + ' imported history. Pay uses the amount already saved for each imported row.');
      if (t.nopay) notes.push(t.nopay + ' imported ticket' + (t.nopay === 1 ? ' has' : 's have') + ' no pay amount and ' + (t.nopay === 1 ? 'is' : 'are') + ' counted here, not guessed.');
      if (t.norate) notes.push(t.norate + ' ticket' + (t.norate === 1 ? ' has' : 's have') + (s.unset ? (hourly ? ' no hourly wage set' : ' no pay % set') : ' no rate') + ' yet and ' + (t.norate === 1 ? 'is' : 'are') + ' not in the total.');
      if (t.pending) notes.push(t.pending + ' ticket' + (t.pending === 1 ? '' : 's') + ' will show pay after sync.');
      if (t.unpaid) notes.push(t.unpaid + ' ticket' + (t.unpaid === 1 ? ' is' : 's are') + ' on a unit not paid by Anarchy and not in the total.');
      if (t.reimbPending) notes.push(t.reimbPending + ' reimbursement' + (t.reimbPending === 1 ? ' is' : 's are') + ' waiting for approval and not in the reimbursements total.');
      var notesHtml = notes.length ? '<div class="card lt-income-notes" id="lt-income-notes">' + notes.map(function (x) { return '<p class="muted">' + esc(x) + '</p>'; }).join('') + '</div>' : '';
      C.layout('My income – ' + y, '<h1 id="lt-income-title">My income – ' + y + '</h1>' +
        '<p class="page-lead">Your own pay for ' + y + (isCur ? ', January 1 to today' : '') + ', added up by month. Imported January–October history is included. Tap a month to see its tickets.</p>' +
        picker + tiles + extra + table + notesHtml +
        '<div class="actions"><a class="btn sec" href="#/my-pay" id="lt-income-to-pay">My pay (this month) →</a> <a class="btn sec" href="#/loads">My load tickets →</a></div>');
    }

    // ---------- Billing history (admin only): imported Nordic tickets + invoices, look back by month / driver / unit ----------
    // Everything here is read-only. Money is what Anarchy SUBMITTED to Nordic (Nordic's approved copy is shown next to it on Invoices).
    function monthPaymentRow(ym) { return (S().list('nordic_month_payments') || []).filter(function (r) { return !r.deleted && r.work_month === ym; })[0] || null; }
    function payStatusText(p) {
      if (!p) return 'No payment record';
      if (p.payment_status === 'paid') return 'Paid' + (p.paid_date ? ' ' + p.paid_date : '');
      return 'No payment stub found';
    }
    var HIST_QUIET = /^(LANE_UNKNOWN|PRODUCT_UNKNOWN|NO_FSC_ROW_ON_WORKBOOK|FSC_PCT_UNKNOWN|PAID_MONTH_LEVEL_STUB|NO_PAYMENT_STUB_FOR_MONTH)/;
    function historyBillingHtml(t) {
      var h = S().get('load_ticket_import', t.id), a = amounts(t), r = a.rates, priced = hasMainRate(r), pay = h ? monthPaymentRow(h.work_month) : null;
      function row(l, v, id) { return v === '' || v == null ? '' : '<tr' + (id ? ' id="' + id + '"' : '') + '><th>' + esc(l) + '</th><td>' + v + '</td></tr>'; }
      var notes = h && h.flags ? h.flags.split(';').filter(function (f) { return f && !HIST_QUIET.test(f); }).map(function (f) { return esc(f); }).join('<br>') : '';
      var rateBits = [];
      if (r && r.rate_m3 != null) rateBits.push(money(r.rate_m3) + '/m³');
      if (r && r.rate_hour != null) rateBits.push(money(r.rate_hour) + '/h');
      if (r && r.rate_wait != null) rateBits.push('wait ' + money(r.rate_wait) + '/h');
      if (r && r.chainup_charge != null) rateBits.push('chain-up ' + money(r.chainup_charge));
      return '<div class="card table-wrap lt-hist-billing" id="lt-hist-billing"><div class="card-h"><b>Nordic billing (as submitted)</b></div><table class="tbl lt-kv">' +
        row('Invoice #', h && h.invoice_no ? esc(h.invoice_no) : '', 'lt-hist-invoice') + row('Workbook sheet', h ? esc(h.sheet_name || '') + ' · ' + esc(monthLabel(h.work_month)) : '') +
        row('Rates on this ticket', priced || rateBits.length ? esc(rateBits.join(' · ')) : '<span class="muted">no rate</span>', 'lt-hist-rates') +
        (a.vol ? row('Volume', money(a.vol)) : '') + (a.hr ? row('Hourly', money(a.hr)) : '') + (a.wait ? row('Wait', money(a.wait)) : '') + (a.chain ? row('Chain-ups', money(a.chain)) : '') +
        a.charges.map(function (c) { return row(c.name, money(c.dollars)); }).join('') +
        row('Ticket total', priced ? '<b id="lt-hist-total">' + money(a.total) + '</b>' : '<span class="muted" id="lt-hist-total">no rate</span>') +
        row('Payment', esc(payStatusText(pay)) + (pay ? ' <span class="muted">(Nordic pays one EFT for the whole month)</span>' : '')) +
        row('Import notes', notes) + row('Source', h ? esc(h.import_ref || '') : '') + '</table></div>';
    }
    // the month of the Nordic invoice the ticket was billed on (a ticket can carry a date outside it, e.g. a typo on the workbook); falls back to the ticket date
    function workMonth(t) { var h = S().get('load_ticket_import', t.id); return (h && h.work_month) || String(t.ticket_date).slice(0, 7); }
    // ---------- Nordic history inside the existing Loads screens (admin only, read-only; fleet_39) ----------
    // Imported Jan–Oct tickets are ordinary rows in the Loads list (month picker, unit / status filter, search, By month / unit). What the
    // list cannot show — the Nordic invoices of that month, FSC as typed, paid status — comes from the admin-only tables, as a card on the
    // Loads page and as extra figures in the Billing report. Drivers never get these tables.
    var SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    function nInv(v) { return v == null || v === '' ? null : +v; }
    function sumN(list, k) { var any = false, n = 0; list.forEach(function (r) { var v = nInv(r[k]); if (v != null) { any = true; n += v; } }); return any ? r2(n) : null; }
    // invoices on a unit reported separately (fleet_43) are kept out of the month's figures and listed on their own
    function sepInvoice(r) { return !!(r && r.unit_id && admin() && sepUnits().some(function (u) { return u.id === r.unit_id; })); }
    function invoiceRows(ym) {
      var rv = curRv();
      return (S().list('nordic_invoices') || []).filter(function (r) { return !r.deleted && r.work_month === ym && (rv === 'all' ? true : rv ? !!(r.unit_id && ownerOp(S().get('units', r.unit_id)) === rv) : !sepInvoice(r)); })
        .sort(function (a, b) { return (+a.invoice_no || 0) - (+b.invoice_no || 0); });
    }
    function sepInvoiceRows(ym) { if (curRv()) return []; return (S().list('nordic_invoices') || []).filter(function (r) { return !r.deleted && r.work_month === ym && sepInvoice(r); }); }
    function sepImport(r) { var t = admin() && sepUnits().length ? S().get('load_tickets', r.id) : null; return !!(t && sepUnitOf(t)); }
    function importRows(ym) {
      var rv = curRv();
      return (S().list('load_ticket_import') || []).filter(function (r) { if (r.deleted || r.work_month !== ym) return false; if (!rv) return !sepImport(r); var t = S().get('load_tickets', r.id); return !!t && inRv(t, rv); });
    }
    function invoiceRange(rows) {
      var nos = rows.map(function (r) { return +r.invoice_no; }).filter(function (n) { return n > 0; }).sort(function (a, b) { return a - b; });
      if (!nos.length) return '';
      var out = [], a = nos[0], b = a;
      for (var i = 1; i <= nos.length; i++) { if (nos[i] === b + 1) { b = nos[i]; continue; } out.push(a === b ? String(a) : a + '–' + b); a = b = nos[i]; }
      return out.join(', ');
    }
    // tickets dated in this month but billed on another month's Nordic invoice (a date typo on the workbook), and the reverse
    function strayTickets(ym) {
      return all().filter(function (t) { return isHistory(t) && String(t.ticket_date).slice(0, 7) === ym && workMonth(t) !== ym; });
    }
    function historyMonthCard(ym) {
      if (!admin() || !ym || ym === 'all') return '';
      var invs = invoiceRows(ym), imps = importRows(ym);
      if (!invs.length && !imps.length) return '';
      var pay = monthPaymentRow(ym), stray = strayTickets(ym);
      var billedHere = all().filter(function (t) { return isHistory(t) && workMonth(t) === ym && String(t.ticket_date).slice(0, 7) !== ym; });
      var due = sumN(invs, 'total_due_submitted'), appr = sumN(invs, 'nordic_approved_total'), subj = sumN(invs, 'subject_to_brokerage');
      var fscN = 0, fscSum = 0; imps.forEach(function (r) { if (r.fsc_amount != null && r.fsc_amount !== '') { fscN++; fscSum += +r.fsc_amount; } });
      var bits = [];
      if (invs.length) bits.push('Invoice' + (invs.filter(function (r) { return +r.invoice_no > 0; }).length === 1 ? '' : 's') + ' <b>' + esc(invoiceRange(invs)) + '</b>');
      bits.push('Total due as submitted <b>' + (due == null ? 'not on file' : money(due)) + '</b>');
      if (appr != null) bits.push('Nordic approved <b>' + money(appr) + '</b>');
      bits.push('<span id="lt-nh-pay">' + esc(payStatusText(pay)) + '</span>' + (pay && pay.payment_status === 'paid' ? ' <span class="muted">(Nordic pays one EFT for the whole month)</span>' : ''));
      if (fscN) bits.push('FSC as typed by Anarchy <b>' + money(fscSum) + '</b> on ' + fscN + ' ticket' + (fscN === 1 ? '' : 's') + ' <span class="muted">(Nordic sets the final %)</span>');
      var notes = [];
      if (!imps.length) notes.push('<b>No ticket detail for ' + esc(monthLabel(ym)) + '.</b> The ' + esc(monthLabel(ym)) + ' invoice workbook was not available, so only the invoice-level figures from Nordic are shown' + (invs.length ? '' : '') + '.');
      if (stray.length) notes.push(stray.length + ' ticket' + (stray.length === 1 ? '' : 's') + ' dated in ' + esc(monthLabel(ym)) + ' ' + (stray.length === 1 ? 'was' : 'were') + ' billed on the ' + esc(monthLabel(workMonth(stray[0]))) + ' invoice (' + stray.map(function (t) { return esc(t.ticket_number || t.ticket_date); }).join(', ') + ').');
      if (billedHere.length) notes.push(billedHere.length + ' ticket' + (billedHere.length === 1 ? ' is' : 's are') + ' billed on this month\'s invoice but dated in another month (' + billedHere.map(function (t) { return esc(t.ticket_number || '') + ' ' + esc(t.ticket_date); }).join(', ') + ').');
      if (pay && pay.note) notes.push(esc(pay.note));
      var sepI = sepInvoiceRows(ym);
      if (sepI.length) notes.push('<b>' + esc(sepTitle()) + ':</b> Nordic invoice' + (sepI.length === 1 ? ' ' : 's ') + esc(invoiceRange(sepI)) + ' (' + money(sumN(sepI, 'total_due_submitted') || 0) + ' total due) is not in the figures above.');
      var rows = invs.map(function (r) {
        return '<tr data-inv="' + esc(r.invoice_no) + '"><td><b>' + esc(r.invoice_no) + '</b></td><td>' + esc(r.unit_label || r.sheet_name || '') + '</td><td class="num hide-sm">' + (r.tickets == null ? '' : r.tickets) + '</td>' +
          '<td class="num hide-sm">' + (r.subject_to_brokerage == null ? '—' : money(r.subject_to_brokerage)) + '</td><td class="num">' + (r.total_due_submitted == null ? '—' : money(r.total_due_submitted)) + '</td><td class="num hide-sm">' + (r.nordic_approved_total == null ? '—' : money(r.nordic_approved_total)) + '</td></tr>';
      }).join('');
      return '<div class="card table-wrap lt-nordic-hist" id="lt-nordic-history" data-month="' + esc(ym) + '"><div class="card-h"><b>Nordic invoices · ' + esc(monthLabel(ym)) + '</b> <span class="muted">imported, as Anarchy submitted them</span></div>' +
        '<p class="lt-nh-line">' + bits.join(' · ') + '</p>' + notes.map(function (n) { return '<p class="muted lt-nh-note">' + n + '</p>'; }).join('') +
        (rows ? '<table class="tbl"><thead><tr><th>Invoice #</th><th>Truck</th><th class="num hide-sm">Tickets</th><th class="num hide-sm">Subject to brokerage</th><th class="num">Total due</th><th class="num hide-sm">Nordic approved</th></tr></thead><tbody>' + rows + '</tbody></table>' : '') + '</div>';
    }
    // everything the Billing report needs for past months (null when nothing was imported, then the report is exactly as before)
    function historyForReport() {
      if (!admin()) return null;
      var invs = (S().list('nordic_invoices') || []).filter(function (r) { return !r.deleted && !sepInvoice(r); });
      if (!invs.length) return null;
      var set = {}; invs.forEach(function (r) { set[r.work_month] = 1; });
      var months = Object.keys(set).sort();
      var imps = (S().list('load_ticket_import') || []).filter(function (r) { return !r.deleted && !sepImport(r); });
      var cust = {}, custMonths = {};
      imps.forEach(function (r) {
        var t = S().get('load_tickets', r.id); if (!t || t.deleted) return;
        var c = sheetCustomer(t) || (window.FleetNordic && FleetNordic.nordicCustomer ? FleetNordic.nordicCustomer(t.customer) : t.customer) || '(no customer)';
        custMonths[r.work_month] = 1; cust[c] = cust[c] || {}; cust[c][r.work_month] = (cust[c][r.work_month] || 0) + (+r.line_amount || 0);
      });
      var out = months.map(function (m) {
        var rows = invoiceRows(m), ims = importRows(m), fscN = 0, fscSum = 0;
        ims.forEach(function (r) { if (r.fsc_amount != null && r.fsc_amount !== '') { fscN++; fscSum += +r.fsc_amount; } });
        var pay = monthPaymentRow(m), sub = sumN(rows, 'subject_to_brokerage'), br = sumN(rows, 'brokerage_amount');
        var invNo = {}; rows.forEach(function (r) { if (r.unit_id && +r.invoice_no > 0) invNo[nordicTab(C.unitNo(r.unit_id))] = r.invoice_no; });
        return { month: m, label: SHORT_MONTHS[+m.slice(5, 7) - 1], invoices: rows.length, invRange: invoiceRange(rows), invByUnit: invNo, firstInvoice: (rows.filter(function (r) { return +r.invoice_no > 0; })[0] || {}).invoice_no || null,
          invDate: (rows.filter(function (r) { return r.invoice_date; })[0] || {}).invoice_date || null,
          brokerageRate: (rows.filter(function (r) { return r.brokerage_rate != null; })[0] || {}).brokerage_rate,
          brokerageRates: rows.filter(function (r) { return r.brokerage_rate != null; }).map(function (r) { return +r.brokerage_rate; }).filter(function (r, i, l) { return l.indexOf(r) === i; }),
          lines: sumN(rows, 'gross_lines'), wait: sumN(rows, 'wait_amount'), chain: sumN(rows, 'chain_ups'), subject: sub, brokerage: br, gst: sumN(rows, 'gst'),
          due: sumN(rows, 'total_due_submitted'), approved: sumN(rows, 'nordic_approved_total'), tickets: ims.length, detail: ims.length > 0, fscN: fscN, fscAmount: fscN ? r2(fscSum) : null,
          pay: pay ? { status: pay.payment_status, paidDate: pay.paid_date, eft: nInv(pay.eft_amount), monthEnd: nInv(pay.month_end_invoice_total), note: pay.note || '', check: pay.check_note || '' } : null,
          payText: payStatusText(pay) };
      });
      var custList = Object.keys(cust).map(function (c) {
        var vals = months.filter(function (m) { return custMonths[m]; }).map(function (m) { return r2(cust[c][m] || 0); });
        return { customer: c, vals: vals, total: r2(vals.reduce(function (a, b) { return a + b; }, 0)) };
      }).sort(function (a, b) { return b.total - a.total; });
      return { months: out, detailMonths: months.filter(function (m) { return custMonths[m]; }), customers: custList };
    }
    function route(p, q) {
      var m;
      if (p === '/loads') { pageList(q); return true; }
      if (p === '/load/new') { pageForm(q, null); return true; }
      if ((m = p.match(/^\/load\/([0-9a-fA-F-]{36})$/))) { pageForm(q, m[1]); return true; }
      if (p === '/load-rates') { pageRates(); return true; }
      if ((m = p.match(/^\/load-rate\/(new|default|[0-9a-fA-F-]{36})$/))) { pageRateForm(q, m[1]); return true; }
      if ((m = p.match(/^\/load-rate\/([0-9a-fA-F-]{36})\/history$/))) { pageRateHistory(m[1]); return true; }
      if ((m = p.match(/^\/load-lane\/(new|[0-9a-fA-F-]{36})$/))) { pageLaneForm(q, m[1]); return true; }
      if ((m = p.match(/^\/load-axle\/(new|[0-9a-fA-F-]{36})$/))) { pageAxleForm(q, m[1]); return true; }
      if (p === '/my-pay') { pagePay(q, me().id); return true; }
      if (p === '/my-income') { pageIncome(q); return true; }
      if (p === '/lease/loads') { pageLease(q); return true; }
      if ((m = p.match(/^\/lease\/load\/([0-9a-fA-F-]{36})$/))) { pageLeaseTicket(m[1]); return true; }
      if (p === '/driver-pay') { if (C.isAdmin && C.isAdmin()) pagePayList(q); else C.go('#/my-pay'); return true; }
      if ((m = p.match(/^\/driver-pay\/([0-9a-fA-F-]{36})\/statement$/))) { pagePayStatement(q, m[1]); return true; } // SAMPLE v84
      if ((m = p.match(/^\/driver-pay\/([0-9a-fA-F-]{36})$/))) { pagePay(q, m[1]); return true; }
      return false;
    }
    return { leaseSummary: leaseSummary, leaseDriverRows: leaseRows, leaseOps: leaseOps, payType: payType, payLabel: payLabel, payTypeName: payTypeName, ratesOnFor: ratesOnFor, hourlyWage: hourlyWage, savePayAccess: savePayAccess, payHomeCardHtml: payHomeCardHtml, route: route, adminTile: adminTile, driverCard: driverCard, sum: sum, monthSum: monthSum, yearSum: yearSum, yearsWithTickets: yearsWithTickets, sepTileText: sepTileText, applyFilter: applyFilter, readFilter: readFilter, buildWorkbook: buildWorkbook, writeWorkbook: writeWorkbook, monthSheetName: monthSheetName, ticketsByMonth: ticketsByMonth, loadXLSX: loadXLSX, buildImport: buildImport, buildLaneImport: buildLaneImport, amounts: amounts, canApprove: canApprove, matchLane: matchLane, mergeLane: mergeLane, EXPORT_BLANK_ROWS: EXPORT_BLANK_ROWS, freezeXlsxHeaders: freezeXlsxHeaders, lineHaulFor: lineHaulFor, payBaseFor: payBaseFor, payFor: payFor, payPercent: payPercent, paySetting: paySetting, monthPay: monthPay, payMonthBreakdown: payMonthBreakdown, payPie: payPie, payOverviewTiles: payOverviewTiles, payPctEditor: payPctEditor, savePayPercent: savePayPercent };
  };
})();
