/* Fleet Manager — truck & trailer binder: the paperwork Alberta (NSC), CVSA roadside inspectors and
   US DOT / FMCSA expect for each unit. Status per item (on file / missing / expired / expiring / N/A),
   photo or PDF per item (kept on the phone for roadside use with no service) and a big "Show inspector" view.
   Plugs into app.js like safety.js. Paperwork only — not mechanical items. */
(function () {
  'use strict';
  // ---------- requirement list (as researched Dec 2026; see README "Binder sources") ----------
  // tags: AB = Alberta provincial, EP = Canada extra-provincial (NSC / federal), CVSA = roadside inspection, US = US DOT / FMCSA
  // req: 'always' | 'if' (cond flag must be on) | 'rec' (recommended)   ·   auto: unit date column used for the expiry
  var FLAGS = [
    ['extra_provincial', 'Runs outside Alberta', 'IRP plates, IFTA, federal hours-of-service / ELD rules'],
    ['crosses_us', 'Crosses into the US', 'USDOT number, US insurance (MCS-90), UCR'],
    ['hauls_dg', 'Hauls dangerous goods', 'TDG shipping documents and TDG training certificate'],
    ['leased', 'Leased / owner-operator unit', 'copy of the lease in the unit'],
    ['oversize', 'Runs on oversize / overweight permits', 'permit in the unit']
  ];
  var ITEMS = [
    // ---- truck / tractor ----
    { key: 'registration', sec: 'truck', title: 'Registration certificate (cab card)', tags: ['AB', 'CVSA'], req: 'always', auto: 'registration_expiry', expires: true,
      why: 'Carry the registration for the unit and produce it on request.', src: ['https://commercial-driver-training.511.alberta.ca/module/module/4'] },
    { key: 'insurance', sec: 'truck', title: 'Insurance pink card (financial responsibility card)', tags: ['AB', 'CVSA'], req: 'always', auto: 'insurance_expiry', expires: true,
      why: 'Produce the pink card on request (Traffic Safety Act s.167). An approved electronic card is accepted. Commercial liability $1M min ($2M for ERAP dangerous goods).', src: ['https://kings-printer.alberta.ca/documents/Acts/t06.pdf', 'https://www.canlii.org/en/ab/laws/regu/alta-reg-314-2002/latest/alta-reg-314-2002.html'] },
    { key: 'cvip', sec: 'truck', title: 'CVIP inspection certificate (decal on the unit)', tags: ['AB', 'CVSA', 'US'], req: 'always', auto: 'cvip_expiry', expires: true,
      why: 'Annual CVIP certificate must be produced on request; decal on the unit. FMCSA accepts Canadian provincial inspections as the US annual inspection (49 CFR 396.17 / 396.23).', src: ['https://www.alberta.ca/vehicle-inspection-program-commercial-vehicles', 'https://www.fmcsa.dot.gov/safety/do-canadian-provincial-inspections-meet-fmcsa-standards'] },
    { key: 'sfc', sec: 'truck', title: 'Safety Fitness Certificate (NSC) copy', tags: ['AB', 'EP', 'CVSA'], req: 'always', expires: true, numberLabel: 'NSC / SFC number',
      why: 'A copy must be carried in each vehicle that needs the certificate (11,794 kg+ in Alberta, 4,500 kg+ outside Alberta).', src: ['https://www.alberta.ca/pre-entry-requirements-commercial-carriers'] },
    { key: 'nsc13', sec: 'truck', title: 'Trip inspection schedule (NSC Standard 13, Schedule 1)', tags: ['AB', 'CVSA'], req: 'always',
      why: 'The complete trip inspection schedule must be in the vehicle and produced on request. (This app shows the Schedule 1 items in every pre-trip.)', src: ['https://kings-printer.alberta.ca/documents/Regs/2009_121.pdf'] },
    { key: 'irp', sec: 'truck', title: 'IRP cab card (apportioned registration)', tags: ['EP', 'US', 'CVSA'], req: 'if', cond: 'extra_provincial', expires: true,
      why: 'For apportioned (IRP) plates: the cab card must be carried in the vehicle it describes. Alberta accepts an electronic copy if it opens with no service.', src: ['https://www.ontario.ca/files/2024-03/mto-international-registration-plan-irp-15-carrier-manual-en-2024-03-11.pdf', 'https://open.alberta.ca/dataset/f93f4d2d-7925-4372-9eb1-47a8afbb55a0/resource/5e699862-020f-432c-b900-483b6fad02f3/download/jsg-peace-officer-bulletin-18-2018.pdf'] },
    { key: 'ifta', sec: 'truck', title: 'IFTA licence copy (decals on both sides of the cab)', tags: ['EP', 'US', 'CVSA'], req: 'if', cond: 'extra_provincial', expires: true,
      why: 'A legible copy of the IFTA licence in each qualified vehicle; expires Dec 31 each year. Not needed if you only run Alberta.', src: ['https://www.iftach.org/manuals/2017/AA/Articles%20of%20Agreement%20January%202017.pdf'] },
    { key: 'eld', sec: 'truck', title: 'ELD info packet (user manual, data-transfer sheet, malfunction sheet)', tags: ['EP', 'US', 'CVSA'], req: 'if', cond: 'ep_or_us',
      why: 'Canada (federal carriers): user manual + data-transfer + malfunction instructions. US: data-transfer + malfunction sheets (US manual rule rescinded July 2026). Electronic copies OK. Alberta-only carriers have no ELD rule.', src: ['https://laws-lois.justice.gc.ca/eng/regulations/SOR-2005-313/section-77.html', 'https://www.ecfr.gov/current/title-49/section-395.22'] },
    { key: 'blank_logs', sec: 'truck', title: 'Blank paper logs — 15 days (Canada) / 8 days (US)', tags: ['EP', 'US', 'CVSA'], req: 'if', cond: 'ep_or_us',
      why: 'For an ELD malfunction: at least 15 days of blank daily logs in Canada, 8 days of blank graph-grids in the US.', src: ['https://laws-lois.justice.gc.ca/eng/regulations/SOR-2005-313/section-77.html', 'https://www.ecfr.gov/current/title-49/section-395.22'] },
    { key: 'usdot', sec: 'truck', title: 'USDOT number / MC authority (copy; number on both doors)', tags: ['US'], req: 'if', cond: 'crosses_us', numberLabel: 'USDOT number',
      why: 'A USDOT number is required before running in the US (MC authority + BOC-3 process agents if for-hire regulated freight). Carrying the registration letter is recommended.', src: ['https://www.ecfr.gov/current/title-49/section-385.301', 'https://www.fmcsa.dot.gov/faq/what-operating-authority-mc-number-and-who-needs-it'] },
    { key: 'mcs90', sec: 'truck', title: 'Proof of US insurance (MCS-90 endorsement), English copy', tags: ['US'], req: 'if', cond: 'crosses_us',
      why: 'Vehicles of Canadian carriers must carry a legible English copy of the MCS-90 (or MCS-82) in the US, or be refused entry (49 CFR 387.7(f)).', src: ['https://www.ecfr.gov/current/title-49/section-387.7'] },
    { key: 'ucr', sec: 'truck', title: 'UCR registration receipt (current year)', tags: ['US'], req: 'rec', cond: 'crosses_us', expires: true,
      why: 'Canadian carriers in US interstate commerce must register in UCR every year; carrying the receipt is recommended.', src: ['https://plan.ucr.gov/frequently-asked-questions/'] },
    { key: 'lease', sec: 'truck', title: 'Lease / owner-operator agreement copy', tags: ['US', 'AB'], req: 'if', cond: 'leased', expires: true,
      why: 'US: a copy of the lease (or a statement of its terms) must be carried in the equipment (49 CFR 376.11). Recommended in Alberta too.', src: ['https://www.ecfr.gov/current/title-49/subtitle-B/chapter-III/subchapter-B/part-376/subpart-B/section-376.11'] },
    { key: 'oversize', sec: 'truck', title: 'Oversize / overweight permit', tags: ['AB', 'CVSA'], req: 'if', cond: 'oversize', expires: true, numberLabel: 'Permit number',
      why: 'Keep the permit and its conditions with the unit while running on it.', src: ['https://www.alberta.ca/commercial-vehicle-oversize-and-overweight-permits'] },
    // ---- trailer ----
    { key: 'registration', sec: 'trailer', title: 'Trailer registration certificate', tags: ['AB', 'CVSA'], req: 'always', auto: 'registration_expiry', expires: true,
      why: 'Carry the trailer\'s registration (keep it in the truck binder when the trailer has no document box).', src: ['https://commercial-driver-training.511.alberta.ca/module/module/4'] },
    { key: 'cvip', sec: 'trailer', title: 'Trailer CVIP certificate (decal on the trailer)', tags: ['AB', 'CVSA', 'US'], req: 'always', auto: 'cvip_expiry', expires: true,
      why: 'Trailers need their own annual CVIP certificate and decal; accepted in the US as the annual inspection.', src: ['https://www.alberta.ca/vehicle-inspection-program-commercial-vehicles', 'https://www.fmcsa.dot.gov/safety/do-canadian-provincial-inspections-meet-fmcsa-standards'] },
    { key: 'insurance', sec: 'trailer', title: 'Trailer insurance / policy schedule', tags: ['AB'], req: 'rec', auto: 'insurance_expiry', expires: true,
      why: 'Liability usually rides on the power unit\'s policy; keep the schedule listing the trailer.', src: ['https://www.canlii.org/en/ab/laws/regu/alta-reg-314-2002/latest/alta-reg-314-2002.html'] },
    { key: 'lease', sec: 'trailer', title: 'Trailer lease / interchange agreement', tags: ['US', 'AB'], req: 'if', cond: 'leased', expires: true,
      why: 'Copy of the lease or interchange agreement with the equipment (49 CFR 376.11).', src: ['https://www.ecfr.gov/current/title-49/subtitle-B/chapter-III/subchapter-B/part-376/subpart-B/section-376.11'] },
    { key: 'oversize', sec: 'trailer', title: 'Oversize / overweight permit', tags: ['AB', 'CVSA'], req: 'if', cond: 'oversize', expires: true, numberLabel: 'Permit number',
      why: 'Keep the permit and its conditions with the unit.', src: ['https://www.alberta.ca/commercial-vehicle-oversize-and-overweight-permits'] },
    // ---- each trip / load (shown in the truck binder; never counted as "missing") ----
    { key: 'trip_inspection', sec: 'trip', title: 'Daily trip inspection report (today)', tags: ['AB', 'CVSA', 'US'], req: 'always', autoTrip: true,
      why: 'Driver must have the current trip inspection report and produce it on request (NSC 13; US 49 CFR 396.11/396.13). Filled in this app.', src: ['https://kings-printer.alberta.ca/documents/Regs/2009_121.pdf', 'https://www.ecfr.gov/current/title-49/subtitle-B/chapter-III/subchapter-B/part-396/section-396.11'] },
    { key: 'bol', sec: 'trip', title: 'Bill of lading / manifest for the load', tags: ['AB', 'CVSA'], req: 'always', perTrip: true,
      why: 'A copy of the bill of lading (or waybill / manifest) must be in the vehicle while hauling the goods (AR 313/2002 s.12).', src: ['https://www.canlii.org/en/ab/laws/regu/alta-reg-313-2002/latest/alta-reg-313-2002.html'] },
    { key: 'tdg_doc', sec: 'trip', title: 'TDG shipping document (within reach) + ERAP if required', tags: ['AB', 'EP', 'CVSA', 'US'], req: 'if', cond: 'hauls_dg', perTrip: true,
      why: 'Dangerous goods: shipping document within the driver\'s reach (US: hazmat shipping papers).', src: ['https://tc.canada.ca/en/dangerous-goods/tdg-bulletin-tdg-training'] },
    { key: 'trip_permit', sec: 'trip', title: 'Trip permit (temporary registration / fuel)', tags: ['EP', 'US'], req: 'if', cond: 'ep_or_us', perTrip: true, expires: true,
      why: 'Only when the unit enters a jurisdiction it is not plated / IFTA-licensed for.', src: ['https://open.alberta.ca/dataset/da0a07b9-4be8-48ab-807e-574a78d8a043/resource/ff267997-26e2-43fe-a68b-0da1f99e586c/download/trans-commercial-safety-in-alberta-2022-complete.pdf'] },
    // ---- driver (lives in the driver's safety file) ----
    { key: 'licence', sec: 'driver', title: 'Driver\'s licence (class + air brake)', tags: ['AB', 'CVSA', 'US'], req: 'always', driver: 'licence_expiry', why: 'Valid licence for the vehicle class. Canadian licence is accepted in the US.', src: ['https://cvsa.org/inspections/all-inspection-levels'] },
    { key: 'medical', sec: 'driver', title: 'Medical (on file with the licence)', tags: ['AB', 'CVSA', 'US'], req: 'always', driver: 'medical_expiry', why: 'Class 1–4 drivers need a current medical; US accepts the Canadian licence medical.', src: ['https://cvsa.org/inspections/all-inspection-levels'] },
    { key: 'hos', sec: 'driver', title: 'Hours of service: today + previous 14 days (Canada) / 7 days (US)', tags: ['EP', 'CVSA', 'US'], req: 'always', perTrip: true, why: 'Shown from the ELD or paper logs on request.', src: ['https://laws-lois.justice.gc.ca/eng/regulations/SOR-2005-313/fulltext.html'] },
    { key: 'tdg_cert', sec: 'driver', title: 'TDG training certificate', tags: ['AB', 'EP', 'CVSA'], req: 'if', cond: 'hauls_dg', ticket: 'TDG', why: 'Driver must carry a valid TDG training certificate and show it on request.', src: ['https://tc.canada.ca/en/dangerous-goods/tdg-bulletin-tdg-training'] }
  ];
  var TAG = { AB: 'Alberta', EP: 'Canada extra-provincial', CVSA: 'CVSA', US: 'US DOT' };
  var SEC = { truck: 'Truck / tractor binder', trailer: 'Trailer binder', trip: 'Each trip / load', driver: 'Driver documents (in your safety file)' };
  var ST = { ok: 'On file', soon: 'Expires ≤ 30 days', expired: 'Expired', missing: 'Missing', na: 'N/A', trip: 'Each trip', today: 'Not done today' };

  window.FleetBinder = function (C) {
    var esc = C.esc, icon = C.icon;
    function S() { return C.S; }
    function admin() { return C.isAdmin(); }
    function me() { return C.user; }
    function today() { return C.today(); }
    // deterministic row id per unit + item, so two devices filling the same item offline merge into one row
    function rowId(unitId, key) {
      var s = unitId + ':' + key, h = '';
      [0x811c9dc5, 0x01000193, 0x9e3779b9, 0x85ebca6b].forEach(function (seed) {
        var x = seed >>> 0;
        for (var i = 0; i < s.length; i++) { x = (x ^ s.charCodeAt(i)) >>> 0; x = Math.imul(x, 16777619) >>> 0; x = (x ^ (x >>> 13)) >>> 0; }
        h += ('00000000' + x.toString(16)).slice(-8);
      });
      return h.slice(0, 8) + '-' + h.slice(8, 12) + '-5' + h.slice(13, 16) + '-' + ((parseInt(h[16], 16) & 3) | 8).toString(16) + h.slice(17, 20) + '-' + h.slice(20, 32);
    }
    function rowOf(u, key) { return S().get('binder_docs', rowId(u.id, key)) || S().list('binder_docs').filter(function (r) { return r.unit_id === u.id && r.item_key === key; })[0] || null; }
    function defaults() { var d = C.DB.settings.binder_defaults; return d && typeof d === 'object' ? d : {}; }
    function flag(u, f) {
      if (f === 'ep_or_us') return flag(u, 'extra_provincial') || flag(u, 'crosses_us');
      return u[f] === true || u[f] === false ? u[f] : !!defaults()[f];
    }
    function itemsFor(u) { return ITEMS.filter(function (i) { return u.type === 'trailer' ? i.sec === 'trailer' : i.sec !== 'trailer'; }); }
    function mineIds() {
      if (!me()) return [];
      var ids = C.equipUnits(C.myEquip());
      C.DB.units.forEach(function (u) { if (u.driver_id === me().id && ids.indexOf(u.id) < 0) ids.push(u.id); });
      return ids;
    }
    function canSee(u) { return admin() || mineIds().indexOf(u.id) >= 0; }
    function canEdit(u) { return admin() || mineIds().indexOf(u.id) >= 0; }
    function lvl(exp) { var d = C.daysBetween(today(), exp); return d < 0 ? 'expired' : d <= 30 ? 'soon' : 'ok'; }
    function maxDate(a, b) { return !a ? b : !b ? a : a > b ? a : b; }
    // the driver whose documents show in a truck binder: the viewer (drivers) or whoever picked the truck (admins)
    function driverFor(u) {
      if (!admin()) return me().id;
      var e = S().list('driver_equipment').filter(function (x) { return x.truck_id === u.id || (x.trailer_ids || []).indexOf(u.id) >= 0; }).sort(function (a, b) { return String(b.selected_at).localeCompare(String(a.selected_at)); })[0];
      return e ? e.driver_id : u.driver_id || null;
    }
    function status(u, it) {
      var row = rowOf(u, it.key), out = { item: it, row: row, files: row ? row.file_paths || [] : [], exp: null, st: 'missing', note: '' };
      if (it.cond && !flag(u, it.cond)) { out.st = 'na'; out.note = 'Not needed: ' + condText(it.cond); return out; }
      if (row && row.na) { out.st = 'na'; out.note = 'Marked not needed by an admin'; return out; }
      if (it.driver || it.ticket) {
        var wid = driverFor(u); out.driverId = wid;
        if (!wid) { out.st = 'trip'; out.note = 'No driver picked this unit'; return out; }
        if (it.driver) { var rec = S().list('worker_records').filter(function (r) { return r.worker_id === wid; })[0]; out.exp = rec && rec[it.driver] || null; }
        else {
          var tk = S().list('tickets').filter(function (t) { return t.worker_id === wid && /^TDG/.test(t.ticket_type || ''); }).sort(function (a, b) { return String(b.expires_on || '9999').localeCompare(String(a.expires_on || '9999')); })[0];
          if (tk) { out.exp = tk.expires_on; out.files = tk.photo_paths || []; if (!tk.expires_on) { out.st = 'ok'; return out; } }
        }
        out.st = out.exp ? lvl(out.exp) : 'missing'; return out;
      }
      if (it.autoTrip) {
        var t = today(), done = C.inspections().filter(function (i) { return i.kind === 'pre_trip' && C.localDay(i.inspected_at) === t && (i.unit_id === u.id || (i.trailer_ids || []).indexOf(u.id) >= 0); })[0];
        out.inspection = done || null; out.st = done ? 'ok' : 'today'; return out;
      }
      out.exp = maxDate(row && row.expires_on, it.auto ? u[it.auto] : null);
      var copy = out.files.length > 0 || !!(row && row.in_vehicle);
      if (out.exp) out.st = lvl(out.exp);
      else if (copy) out.st = 'ok';
      else out.st = it.perTrip ? 'trip' : 'missing';
      if (out.st === 'ok' && !copy && it.auto) out.note = 'Date on the unit record — no copy uploaded yet';
      return out;
    }
    function condText(c) { return { extra_provincial: 'unit stays in Alberta', crosses_us: 'unit does not cross into the US', hauls_dg: 'no dangerous goods', leased: 'not a leased unit', oversize: 'no oversize permits', ep_or_us: 'unit stays in Alberta' }[c] || c; }
    function binder(u) { return itemsFor(u).map(function (it) { return status(u, it); }); }
    // gaps that count on dashboards: required, unit paperwork (not trip / driver), missing or expired
    function gaps(u) { return binder(u).filter(function (s) { return (s.item.sec === 'truck' || s.item.sec === 'trailer') && s.item.req !== 'rec' && (s.st === 'missing' || s.st === 'expired'); }); }
    function soon(u) { return binder(u).filter(function (s) { return (s.item.sec === 'truck' || s.item.sec === 'trailer') && s.item.req !== 'rec' && s.st === 'soon'; }); }
    function liveUnits() { return C.DB.units.filter(function (u) { return u.status !== 'sold'; }); }
    function pill(st) { var cls = { ok: 'p-green', soon: 'p-amber', expired: 'p-red', missing: 'p-red', na: 'p-grey', trip: 'p-blue', today: 'p-amber' }[st]; return '<span class="pill ' + cls + '" data-st="' + st + '">' + esc(ST[st]) + '</span>'; }
    function tags(it) { return it.tags.map(function (t) { return '<span class="tag tag-' + t.toLowerCase() + '">' + esc(TAG[t]) + '</span>'; }).join(''); }
    function reqText(it) { return it.req === 'always' ? 'Required' : it.req === 'rec' ? 'Recommended' + (it.cond ? ' · if ' + FLAGS.concat([['ep_or_us', 'runs outside Alberta or into the US']]).filter(function (f) { return f[0] === it.cond; }).map(function (f) { return f[1].toLowerCase(); })[0] : '') : 'Required if ' + FLAGS.concat([['ep_or_us', 'runs outside Alberta or into the US']]).filter(function (f) { return f[0] === it.cond; }).map(function (f) { return f[1].toLowerCase(); })[0]; }
    function host(url) { try { return new URL(url).hostname.replace(/^www\./, ''); } catch (e) { return url; } }
    function cachedTag(p) { var f = S().files[p]; return f ? '<span class="offline-tag" title="Saved on this device — opens with no service">' + icon('check', 'ic-xs') + ' on this phone</span>' : ''; }
    function fileBtns(paths, big) {
      return (paths || []).map(function (p, n) {
        return /\.pdf$/i.test(p) ? '<a class="btn ' + (big ? 'big ' : 'sm ') + 'sec file-btn" data-file-link="' + esc(p) + '">' + icon('fileText') + ' Open PDF' + (paths.length > 1 ? ' ' + (n + 1) : '') + '</a>' + cachedTag(p)
          : '<span class="file-photo">' + C.photoTag(p, big ? 'insp-photo' : 'thumb') + cachedTag(p) + '</span>';
      }).join(' ');
    }
    // download every file of these units onto the phone so they open at the roadside with no service
    function cacheUnits(units) {
      if (!C.online()) return Promise.resolve(0);
      var paths = []; units.forEach(function (u) { binder(u).forEach(function (s) { (s.files || []).forEach(function (p) { if (!S().files[p]) paths.push(p); }); }); });
      return paths.reduce(function (p, path) { return p.then(function (n) { return S().fileUrl(path).then(function (url) { return n + (url ? 1 : 0); }); }); }, Promise.resolve(0));
    }

    // ---------- pages ----------
    function back(href, text) { return '<p class="no-print crumb"><a href="' + href + '">← ' + esc(text) + '</a></p>'; }
    function unitTitle(u) { return esc(u.unit_number) + ' <span class="muted">' + esc(u.type) + (u.make || u.model ? ' · ' + esc([u.year, u.make, u.model].filter(Boolean).join(' ')) : '') + '</span>'; }
    function summary(list) {
      var c = { ok: 0, soon: 0, bad: 0, na: 0 };
      list.forEach(function (s) { if (s.item.sec === 'trip' || s.item.sec === 'driver') return; if (s.st === 'ok') c.ok++; else if (s.st === 'soon') c.soon++; else if (s.st === 'na') c.na++; else if (s.item.req !== 'rec') c.bad++; });
      return c;
    }
    function pageBinder(q, id) {
      var u = S().get('units', id); if (!u) return C.go('#/binders');
      if (!canSee(u)) return C.layout('Binder', back('#/', 'Home') + '<div class="card"><h1>Binder ' + esc(u.unit_number) + '</h1><p>Pick this unit as your truck or trailer on your home screen first, then its binder opens here.</p><a class="btn" href="#/portal">Go to my equipment</a></div>');
      var list = binder(u), c = summary(list), secs = u.type === 'trailer' ? ['trailer'] : ['truck', 'trip', 'driver'];
      var body = back('#/unit/' + u.id, 'Unit ' + u.unit_number) +
        '<div class="page-head"><h1>' + icon('binder') + ' Binder · ' + unitTitle(u) + '</h1>' +
        '<div class="actions"><a class="btn big-inspector" id="show-inspector" href="#/inspector?unit=' + u.id + '">' + icon('eye') + ' Show inspector</a>' +
        '<button class="btn sec" data-act="bd-cache" data-unit="' + u.id + '">' + icon('download') + ' Save for no service</button></div></div>' +
        '<div class="mini-stats" id="binder-summary"><div class="ms ms-green"><b>' + c.ok + '</b>On file</div><div class="ms ms-amber"><b>' + c.soon + '</b>Expiring ≤ 30 days</div><div class="ms ms-red"><b>' + c.bad + '</b>Missing / expired</div><div class="ms ms-grey"><b>' + c.na + '</b>N/A</div></div>' +
        '<p class="muted">Paperwork only. Tap an item to add a photo or PDF, its expiry and number. Files you open here are kept on this phone for roadside inspections with no service.</p>' +
        secs.map(function (sec) {
          var rows = list.filter(function (s) { return s.item.sec === sec; });
          return '<h2>' + esc(SEC[sec]) + '</h2><div class="card list-card">' + rows.map(function (s) { return itemRow(u, s); }).join('') +
            (sec === 'driver' ? '<div class="list-foot"><a href="#/me">' + icon('user') + ' Open my safety file</a></div>' : '') + '</div>';
        }).join('') +
        (admin() ? flagsCard(u) : '<div class="card muted">Where this unit runs (outside Alberta, into the US, dangerous goods …) is set by an admin and turns items on or off.</div>');
      C.layout('Binder ' + u.unit_number, body);
      if (C.online()) cacheUnits([u]).then(function (n) { if (n && location.hash.indexOf(u.id) >= 0) C.render(); });
    }
    function itemRow(u, s) {
      var it = s.item, r = s.row, open = it.sec === 'driver' ? (it.ticket ? '#/tickets' : '#/me') : it.autoTrip ? (s.inspection ? '#/inspection/' + s.inspection.id : '#/pretrip?kind=pre_trip&unit=' + u.id) : '#/binder/' + u.id + '/item/' + it.key;
      return '<a class="bd-row st-' + s.st + '" href="' + open + '" data-item="' + it.key + '"><div class="bd-main"><div class="bd-title">' + esc(it.title) + '</div>' +
        '<div class="bd-meta">' + tags(it) + '<span class="req req-' + it.req + '">' + esc(reqText(it)) + '</span></div>' +
        (s.exp ? '<div class="muted">Expires ' + esc(s.exp) + ' · ' + C.ago(C.daysBetween(today(), s.exp)) + '</div>' : '') +
        (r && r.doc_number ? '<div class="muted"># ' + esc(r.doc_number) + '</div>' : '') +
        (s.note ? '<div class="muted">' + esc(s.note) + '</div>' : '') +
        (s.files.length ? '<div class="muted">' + icon('file', 'ic-xs') + ' ' + s.files.length + ' file' + (s.files.length > 1 ? 's' : '') + (r && r.in_vehicle ? ' · paper copy in unit' : '') + '</div>' : r && r.in_vehicle ? '<div class="muted">Paper copy in unit</div>' : '') +
        (r ? C.pending('binder_docs', r.id) : '') + '</div><div class="bd-side">' + pill(s.st) + icon('chevron', 'ic-chev') + '</div></a>';
    }
    function flagsCard(u) {
      var d = defaults(), opt = function (f) { var v = u[f[0]] === true ? 'yes' : u[f[0]] === false ? 'no' : ''; return '<label>' + esc(f[1]) + '<select name="' + f[0] + '"><option value=""' + (v === '' ? ' selected' : '') + '>Company default (' + (d[f[0]] ? 'Yes' : 'No') + ')</option><option value="yes"' + (v === 'yes' ? ' selected' : '') + '>Yes</option><option value="no"' + (v === 'no' ? ' selected' : '') + '>No</option></select><span class="hint">' + esc(f[2]) + '</span></label>'; };
      return '<h2>Where this unit runs <span class="muted">(admins)</span></h2><form class="card" data-form="bd-flags" data-unit="' + u.id + '" id="bd-flags"><div class="grid">' + FLAGS.map(opt).join('') + '</div>' +
        '<div class="actions"><button>Save</button><a href="#/binders">Company defaults</a></div></form>';
    }
    function pageItem(q, id, key) {
      var u = S().get('units', id); if (!u) return C.go('#/binders');
      var it = itemsFor(u).filter(function (i) { return i.key === key; })[0]; if (!it) return C.go('#/binder/' + id);
      if (!canSee(u)) return C.go('#/binder/' + id);
      var s = status(u, it), r = s.row || {}, edit = canEdit(u), A = admin();
      DRAFT = { unit: u.id, key: key, files: [], keep: (r.file_paths || []).slice() };
      C.layout(it.title, back('#/binder/' + u.id, 'Binder ' + u.unit_number) +
        '<h1>' + esc(it.title) + ' <span class="muted">· ' + esc(u.unit_number) + '</span></h1>' +
        '<div class="card"><div class="bd-meta">' + tags(it) + '<span class="req req-' + it.req + '">' + esc(reqText(it)) + '</span> ' + pill(s.st) + '</div><p>' + esc(it.why) + '</p>' +
        '<div class="muted">Source: ' + it.src.map(function (x) { return '<a href="' + esc(x) + '" target="_blank" rel="noopener">' + esc(host(x)) + '</a>'; }).join(' · ') + '</div>' +
        (it.auto ? '<div class="muted">Expiry on the unit record: ' + esc(u[it.auto] || '—') + (A ? ' · <a href="#/unit/' + u.id + '/edit">edit unit</a>' : '') + '</div>' : '') + '</div>' +
        (s.files.length ? '<h2>On file</h2><div class="card" id="bd-files">' + fileBtns(s.files, false) + '</div>' : '') +
        (edit ? '<form class="card" data-form="bd-item" id="bd-item"><h2 style="margin-top:0">Update</h2><div class="grid">' +
          ((it.expires || it.auto) ? C.field('Expiry date', 'expires_on', r.expires_on || (it.auto ? u[it.auto] : '') || '', { type: 'date' }) : '') +
          C.field(it.numberLabel || 'Document / policy number', 'doc_number', r.doc_number || '') + '</div>' +
          '<label>Photo or PDF (max 10 MB each)</label><div class="photo-row"><label class="btn sm sec photo-btn">' + icon('camera') + ' Add photo / PDF<input type="file" accept="application/pdf,image/*" data-bd-file hidden></label><span class="thumbs" id="bd-thumbs"></span></div>' +
          '<div id="bd-keep">' + keepHtml() + '</div>' +
          '<label class="confirm"><input type="checkbox" name="in_vehicle"' + (r.in_vehicle ? ' checked' : '') + '><span>The paper copy is in the unit\'s binder</span></label>' +
          C.field('Notes', 'notes', r.notes || '', { type: 'textarea' }) +
          (A ? '<label class="confirm"><input type="checkbox" name="na"' + (r.na ? ' checked' : '') + '><span>Not needed for this unit (N/A)</span></label>' : '') +
          '<div class="actions"><button>Save</button><a class="btn sec" href="#/binder/' + u.id + '">Cancel</a><span class="muted">Works offline — uploads when you have service.</span></div></form>' : ''));
    }
    var DRAFT = null;
    function keepHtml() {
      if (!DRAFT || !DRAFT.keep.length) return '';
      return '<div class="muted" style="margin-top:.4rem">Current files (untick to remove):</div>' + DRAFT.keep.map(function (p, n) { return '<label class="check"><input type="checkbox" data-bd-keep="' + n + '" checked> ' + esc(p.split('/').pop()) + '</label>'; }).join('');
    }
    function draftThumbs() {
      var el = document.getElementById('bd-thumbs'); if (!el) return;
      el.innerHTML = DRAFT.files.map(function (f, n) { return '<span class="thumb-wrap">' + (f.type === 'application/pdf' ? '<span class="pdf-chip">📄 ' + esc(f.name || 'PDF') + '</span>' : '<img class="thumb" src="' + f.url + '" alt="">') + '<button type="button" class="thumb-x" data-act="bd-file-remove" data-n="' + n + '">✕</button></span>'; }).join('');
    }
    document.addEventListener('change', function (e) {
      var t = e.target; if (!t.hasAttribute || !t.hasAttribute('data-bd-file') || !DRAFT) return;
      var file = t.files[0]; t.value = ''; if (!file) return;
      var push = function (blob, type) { DRAFT.files.push({ blob: blob, type: type, name: file.name, url: URL.createObjectURL(blob) }); C.setDirty(true); draftThumbs(); };
      if (file.type === 'application/pdf') { if (file.size > 10485760) return C.toast('That PDF is over 10 MB. Please use a smaller file.'); return push(file, 'application/pdf'); }
      if (!/^image\//.test(file.type)) return C.toast('Please choose a photo or a PDF.');
      C.compressImage(file).then(function (b) { push(b, 'image/jpeg'); }).catch(function (er) { C.toast(er.message); });
    });
    C.acts['bd-file-remove'] = function (el) { DRAFT.files.splice(+el.dataset.n, 1); draftThumbs(); };
    C.forms['bd-item'] = function (f, d) {
      var u = S().get('units', DRAFT.unit), key = DRAFT.key, it = itemsFor(u).filter(function (i) { return i.key === key; })[0], A = admin();
      if (!u || !canEdit(u)) return;
      var old = rowOf(u, key) || {}, keep = DRAFT.keep.filter(function (p, n) { var c = f.querySelector('[data-bd-keep="' + n + '"]'); return !c || c.checked; });
      var paths = [];
      DRAFT.files.reduce(function (p, file, n) {
        return p.then(function () { var path = 'binder/' + u.id + '/' + key + '-' + Date.now().toString(36) + '-' + (n + 1) + '.' + (file.type === 'application/pdf' ? 'pdf' : 'jpg'); paths.push(path); return S().putFile(path, file.blob); });
      }, Promise.resolve()).then(function () {
        var row = Object.assign({}, old, { id: old.id || rowId(u.id, key), unit_id: u.id, item_key: key, file_paths: keep.concat(paths), doc_number: C.str(d.doc_number), expires_on: C.dt(d.expires_on),
          in_vehicle: d.in_vehicle === 'on', notes: C.str(d.notes), na: A ? d.na === 'on' : !!old.na, deleted: false });
        if (!old.id) row.created_by = me().id;
        return S().save('binder_docs', row);
      }).then(function () {
        // an admin's newer expiry for registration / insurance / CVIP also updates the unit record (dashboard reminders)
        var exp = C.dt(d.expires_on);
        if (A && it.auto && exp && (!u[it.auto] || exp > u[it.auto])) return S().save('units', Object.assign({}, u, { [it.auto]: exp }));
      }).then(function () { DRAFT = null; C.flash('ok', it.title + ' saved.'); C.go('#/binder/' + u.id); });
    };
    C.forms['bd-flags'] = function (f, d) {
      if (!admin()) return;
      var u = S().get('units', f.dataset.unit), patch = {};
      FLAGS.forEach(function (x) { patch[x[0]] = d[x[0]] === 'yes' ? true : d[x[0]] === 'no' ? false : null; });
      S().save('units', Object.assign({}, u, patch)).then(function () { C.flash('ok', 'Saved. The binder checklist now matches where unit ' + u.unit_number + ' runs.'); C.render(); });
    };
    C.forms['bd-defaults'] = function (f, d) {
      if (!admin()) return;
      var s = C.DB.settings, o = {}; FLAGS.forEach(function (x) { o[x[0]] = d[x[0]] === 'on'; });
      s.binder_defaults = o; C.saveSettings(s, 'Company binder defaults saved.');
    };
    C.acts['bd-cache'] = function (el) {
      if (!C.online()) return C.toast('No service right now — files you opened before are already on this phone.');
      var u = S().get('units', el.dataset.unit), units = [u].concat(u && u.type === 'truck' ? pairedTrailers(u) : []);
      cacheUnits(units.filter(Boolean)).then(function (n) { C.toast(n ? n + ' file(s) saved on this phone for use with no service.' : 'All binder files are already on this phone.'); C.render(); });
    };
    function pairedTrailers(u) {
      var e = C.myEquip(); if (!e || e.truck_id !== u.id) return [];
      return (e.trailer_ids || []).map(function (id) { return S().get('units', id); }).filter(Boolean);
    }
    // ---- binders overview ----
    function pageBinders() {
      var units = (admin() ? liveUnits() : liveUnits().filter(function (u) { return mineIds().indexOf(u.id) >= 0; }))
        .sort(function (a, b) { return a.type === b.type ? a.unit_number.localeCompare(b.unit_number, 'en', { numeric: true }) : a.type === 'truck' ? -1 : 1; });
      var d = defaults();
      C.layout('Binders', '<div class="page-head"><h1>' + icon('binder') + ' Truck &amp; trailer binders</h1>' + (units.length ? '<div class="actions"><a class="btn" href="#/inspector">' + icon('eye') + ' Show inspector</a></div>' : '') + '</div>' +
        '<p class="muted">What Alberta, CVSA roadside inspectors and US DOT expect in each unit — paperwork only.</p>' +
        '<div class="card table-wrap"><table class="tbl" id="binders-table"><thead><tr><th>Unit</th><th>On file</th><th>Missing / expired</th><th>Expiring</th><th></th></tr></thead><tbody>' +
        (units.map(function (u) { var c = summary(binder(u)); return '<tr data-unit="' + u.id + '"><td><a href="#/binder/' + u.id + '"><b>' + esc(u.unit_number) + '</b></a> <span class="muted">' + esc(u.type) + '</span></td><td>' + c.ok + '</td><td>' + (c.bad ? '<span class="pill p-red">' + c.bad + '</span>' : '<span class="pill p-green">0</span>') + '</td><td>' + (c.soon ? '<span class="pill p-amber">' + c.soon + '</span>' : '0') + '</td><td><a class="btn sm sec" href="#/binder/' + u.id + '">' + icon('binder', 'ic-xs') + ' Binder</a></td></tr>'; }).join('') ||
          '<tr><td colspan="5" class="muted">' + (admin() ? 'No units yet.' : 'Pick your truck and trailer on your home screen to see their binders.') + '</td></tr>') + '</tbody></table></div>' +
        (admin() ? '<h2>Company defaults</h2><form class="card" data-form="bd-defaults" id="bd-defaults"><p class="muted">Applies to every unit unless the unit\'s binder says otherwise. Please confirm these for Anarchy Logistics.</p>' +
          FLAGS.map(function (f) { return '<label class="confirm"><input type="checkbox" name="' + f[0] + '"' + (d[f[0]] ? ' checked' : '') + '><span>' + esc(f[1]) + ' <span class="hint">— ' + esc(f[2]) + '</span></span></label>'; }).join('') +
          '<div class="actions"><button>Save defaults</button></div></form>' +
          '<h2>Requirement list &amp; sources</h2><div class="card table-wrap"><table class="tbl"><thead><tr><th>Item</th><th>Where</th><th>Rule</th><th>Source</th></tr></thead><tbody>' +
          ITEMS.map(function (it) { return '<tr><td><b>' + esc(it.title) + '</b><div class="muted">' + esc(SEC[it.sec]) + '</div></td><td>' + tags(it) + '</td><td>' + esc(reqText(it)) + '</td><td>' + it.src.map(function (x) { return '<a href="' + esc(x) + '" target="_blank" rel="noopener">' + esc(host(x)) + '</a>'; }).join('<br>') + '</td></tr>'; }).join('') +
          '</tbody></table><p class="muted">General guide compiled Dec 2026 — check with your safety officer, insurer or Alberta Transportation for your exact operation.</p></div>' : ''));
    }
    // ---- show inspector: big, clean, one tap per document ----
    function pageInspector(q) {
      var units;
      if (q.unit) { var u0 = S().get('units', q.unit); units = u0 ? [u0].concat(u0.type === 'truck' ? pairedTrailers(u0) : []) : []; }
      else units = mineIds().map(function (id) { return S().get('units', id); }).filter(Boolean);
      units = units.filter(canSee);
      if (!units.length) return C.layout('Show inspector', '<div class="card"><h1>Show inspector</h1><p>Pick your truck and trailer on your home screen first.</p><a class="btn" href="#/portal">My equipment</a></div>');
      var s = C.DB.settings, sfc = null, dot = null;
      units.forEach(function (u) { var r1 = rowOf(u, 'sfc'), r2 = rowOf(u, 'usdot'); if (r1 && r1.doc_number) sfc = r1.doc_number; if (r2 && r2.doc_number) dot = r2.doc_number; });
      var html = '<div class="inspector"><div class="insp-top no-print"><a class="btn sec" href="' + (q.unit ? '#/binder/' + q.unit : '#/binders') + '">' + icon('x') + ' Close</a><span class="muted">Hand the phone to the officer</span></div>' +
        '<div class="insp-carrier"><div class="insp-co">' + esc(s.company_name) + '</div>' + (sfc ? '<div>NSC / Safety Fitness Certificate: <b>' + esc(sfc) + '</b></div>' : '') + (dot ? '<div>USDOT: <b>' + esc(dot) + '</b></div>' : '') + '</div>' +
        units.map(function (u) {
          var list = binder(u).filter(function (x) { return x.item.sec !== 'driver' && x.st !== 'na' && (x.files.length || x.exp || (x.row && (x.row.in_vehicle || x.row.doc_number)) || x.inspection); });
          return '<section class="insp-unit" data-unit="' + u.id + '"><h2>' + icon(u.type === 'trailer' ? 'trailer' : 'truck') + ' Unit ' + esc(u.unit_number) + '</h2>' +
            '<div class="insp-id">' + esc([u.year, u.make, u.model].filter(Boolean).join(' ')) + '<br>Plate <b>' + esc(u.plate || '—') + '</b> (' + esc(u.province || 'AB') + ') · VIN <b>' + esc(u.vin || '—') + '</b></div>' +
            list.map(function (x) {
              return '<div class="insp-doc st-' + x.st + '"><div class="insp-doc-h"><b>' + esc(x.item.title) + '</b>' + (x.exp ? '<span>Valid to <b>' + esc(x.exp) + '</b></span>' : '') + '</div>' +
                (x.row && x.row.doc_number ? '<div>No. <b>' + esc(x.row.doc_number) + '</b></div>' : '') +
                (x.inspection ? '<a class="btn big sec" href="#/inspection/' + x.inspection.id + '">' + icon('clipboard') + ' Open today\'s trip inspection</a>' : '') +
                (x.files.length ? '<div class="insp-files">' + fileBtns(x.files, true) + '</div>' : (x.row && x.row.in_vehicle ? '<div class="muted">Paper copy in the binder</div>' : '')) + '</div>';
            }).join('') + (list.length ? '' : '<p class="muted">No documents on file for this unit yet.</p>') + '</section>';
        }).join('') + '<p class="muted no-print">Driver licence, medical and tickets: <a href="#/me">My safety file</a></p></div>';
      C.layout('Show inspector', html);
      document.body.classList.add('inspector-mode');
      if (C.online()) cacheUnits(units);
    }
    window.addEventListener('hashchange', function () { if (location.hash.indexOf('#/inspector') !== 0) document.body.classList.remove('inspector-mode'); });

    // ---------- dashboard / home hooks ----------
    function myGaps() { var n = 0; mineIds().forEach(function (id) { var u = S().get('units', id); if (u && u.status !== 'sold') n += gaps(u).length; }); return n; }
    function todoTile() {
      var ids = mineIds(); if (!ids.length) return '';
      var n = myGaps(), first = ids[0];
      return '<a class="todo-tile ' + (n ? 't-due' : 't-done') + '" href="' + (ids.length === 1 ? '#/binder/' + first : '#/binders') + '" id="todo-binder">' + icon('binder', 'tile-ic') + '<b>' + (n ? n : '✓') + '</b><span>' + (n ? 'Binder papers missing / expired' : 'Binder papers on file') + '</span></a>';
    }
    function adminTile() {
      var units = liveUnits().filter(function (u) { return gaps(u).length; });
      return '<a class="stat s-binder" href="#binder-gaps" id="tile-binder">' + icon('binder', 'stat-ic') + '<b>' + units.length + '</b>Units with binder gaps</a>';
    }
    function adminCard() {
      var rows = liveUnits().map(function (u) { return { u: u, g: gaps(u), s: soon(u) }; }).filter(function (x) { return x.g.length || x.s.length; })
        .sort(function (a, b) { return b.g.length - a.g.length || a.u.unit_number.localeCompare(b.u.unit_number, 'en', { numeric: true }); });
      return '<div class="card table-wrap" id="binder-gaps"><div class="card-h"><b>' + icon('binder') + ' Binder paperwork</b><a href="#/binders">All binders →</a></div>' +
        (rows.length ? '<table class="tbl"><thead><tr><th>Unit</th><th>Missing / expired</th><th class="hide-sm">Expiring ≤ 30 days</th><th></th></tr></thead><tbody>' + rows.slice(0, 12).map(function (x) {
          var names = function (l) { return l.map(function (g) { return '<a href="#/binder/' + x.u.id + '/item/' + g.item.key + '">' + esc(g.item.title.replace(/ \(.*\)$/, '')) + '</a>'; }).join(', '); };
          return '<tr data-unit="' + x.u.id + '"><td><a href="#/binder/' + x.u.id + '"><b>' + esc(x.u.unit_number) + '</b></a><div class="muted">' + esc(x.u.type) + '</div></td>' +
            '<td>' + (x.g.length ? '<span class="pill p-red">' + x.g.length + '</span> <span class="gap-names">' + names(x.g) + '</span>' : '<span class="pill p-green">0</span>') + '</td>' +
            '<td class="hide-sm">' + (x.s.length ? '<span class="pill p-amber">' + x.s.length + '</span> <span class="gap-names">' + names(x.s) + '</span>' : '—') + '</td>' +
            '<td>' + button(x.u, true) + '</td></tr>';
        }).join('') + '</tbody></table>' : '<p class="muted">Every unit\'s required paperwork is on file. 🎉</p>') + '</div>';
    }
    function button(u, small) { return '<a class="btn ' + (small ? 'sm ' : '') + 'sec bd-btn" href="#/binder/' + u.id + '" data-binder="' + u.id + '">' + icon('binder', 'ic-xs') + ' Binder</a>'; }
    function route(p, q) {
      var m, U = '([0-9a-fA-F-]{36})';
      if (p === '/binders') { pageBinders(); return true; }
      if (p === '/inspector') { pageInspector(q); return true; }
      if ((m = p.match(new RegExp('^/binder/' + U + '/item/([a-z0-9_]+)$')))) { pageItem(q, m[1], m[2]); return true; }
      if ((m = p.match(new RegExp('^/binder/' + U + '$')))) { pageBinder(q, m[1]); return true; }
      return false;
    }
    return { route: route, button: button, todoTile: todoTile, adminTile: adminTile, adminCard: adminCard, myGaps: myGaps, gaps: gaps, binder: binder, rowId: rowId, ITEMS: ITEMS, canSee: canSee };
  };
})();
