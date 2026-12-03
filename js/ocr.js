/* Photo-to-autofill for load tickets.
   FleetOcr.parse(...)  turns OCR text (or Tesseract lines with word boxes) into ticket fields — pure, no DOM, unit-testable in Node.
   FleetOcr.scan(...)   reads a photo on the device (Tesseract.js, bundled in js/vendor/ocr, no network needed once cached) and returns parse() output.
   Nothing here saves anything: the form shows the values, highlights them, and the driver confirms. */
(function (root) {
  'use strict';

  // ---------- small helpers ----------
  function lev(a, b) {
    var m = a.length, n = b.length, d = [], i, j;
    if (!m) return n; if (!n) return m;
    for (i = 0; i <= m; i++) { d[i] = [i]; }
    for (j = 1; j <= n; j++) d[0][j] = j;
    for (i = 1; i <= m; i++) for (j = 1; j <= n; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    return d[m][n];
  }
  function ratio(a, b) { var L = Math.max(a.length, b.length); return L ? 1 - lev(a, b) / L : 1; }
  var LEGAL = /\b(inc|ltd|limited|corp|corporation|co|incorporated|company)\b/g;
  function nameKey(s) { return String(s || '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9 ]+/g, ' ').replace(LEGAL, ' ').replace(/\s+/g, ' ').trim(); }
  // nearest known spelling (customers, places, products): exact > one contains the other (longest known) > close spelling
  function nearest(raw, known) {
    var k = nameKey(raw); if (!k || !known || !known.length) return null;
    var best = null, bestS = 0, i, kk, s;
    for (i = 0; i < known.length; i++) {
      kk = nameKey(known[i]); if (!kk) continue;
      if (kk === k) return { value: known[i], how: 'exact' };
    }
    for (i = 0; i < known.length; i++) {
      kk = nameKey(known[i]); if (kk.length < 4) continue;
      if ((k.indexOf(kk) === 0 || kk.indexOf(k) === 0) && Math.min(k.length, kk.length) >= 4) { s = kk.length; if (s > bestS) { bestS = s; best = { value: known[i], how: 'contains' }; } }
    }
    if (best) return best;
    bestS = 0;
    for (i = 0; i < known.length; i++) {
      kk = nameKey(known[i]); if (kk.length < 4) continue;
      s = ratio(k, kk); if (s >= 0.8 && s > bestS) { bestS = s; best = { value: known[i], how: 'close' }; }
    }
    return best;
  }

  // ---------- labels ----------
  var P = '(?:\\s*\\([^)]{0,28}\\))?';   // optional "(LSD)" / "(m3)" after a label
  var LABELS = [
    ['ticket', '(?:(?:load|truck|field|weigh|haul|delivery)\\s+)?(?:ticket|tkt|tick)\\s*(?:#|no\\.?|n[o0]|num(?:ber)?)?'],
    ['date', '(?:ticket\\s+|delivery\\s+|haul\\s+|service\\s+)?date(?:\\s+of\\s+(?:haul|service))?'],
    ['customer', '(?:customer|bill\\s*to|client|operator|company|sold\\s*to|charge\\s*to|ordered\\s*by|cust)'],
    ['po', '(?:afe\\s*[/#]\\s*po|afe|po\\s*#?|p\\.o\\.|cost\\s*cent(?:re|er)|work\\s*order)'],
    ['from', '(?:from|source(?:\\s+lsd)?|origin|pick\\s*-?\\s*up|loaded\\s+at|well\\s*site|lsd\\s+from)'],
    ['to', '(?:\\bto\\b(?=\\s*[:(\\-])|destination|dest|deliver(?:ed)?\\s+to|facility(?=\\s*[:\\-])|unload(?:ed)?\\s+at)'],
    ['product', '(?:product|fluid(?=\\s{2,}|\\s*[:\\-=]|\\s*$)|commodity|material|description|type\\s+of\\s+fluid)'],
    ['volume', '(?:volume|vol|qty|quantity|cubic\\s+met(?:re|er)s?)(?:\\s*m\\s*[3³])?'],
    ['wait', '(?:wait(?:ing)?(?:\\s*(?:time|hrs?|hours?))?)'],
    ['hours', '(?:total\\s+)?(?:hours|hrs|hr)(?:\\s+worked)?'],
    ['chain', '(?:chain[\\s\\-]*ups?|chains)'],
    ['axles', '(?:axles?|axel)']
  ].map(function (l) { return { key: l[0], re: new RegExp('(?:^|[^A-Za-z0-9])(' + l[1] + ')' + P + '\\s*[:#.\\-=]*\\s*', 'ig') }; });

  function normLine(s) {
    return String(s || '').replace(/[\u2010-\u2015]/g, '-').replace(/[|_]+/g, ' ').replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/\s+$/g, '').replace(/^\s+/g, '').replace(/\t/g, ' ');
  }
  // find label hits in one line: [{key, s (start of label), e (end of label incl. separators)}]
  function hitsIn(text) {
    var out = [];
    LABELS.forEach(function (L) {
      L.re.lastIndex = 0; var m;
      while ((m = L.re.exec(text))) {
        var lead = m[0].length - m[0].replace(/^[^A-Za-z0-9(]/, '').length; // the regex may swallow one leading separator
        if (/^[^A-Za-z0-9]/.test(m[0]) && m[0].charAt(0) !== '\\') lead = 1; else lead = 0;
        out.push({ key: L.key, s: m.index + lead, e: m.index + m[0].length });
        if (m[0].length === 0) L.re.lastIndex++;
      }
    });
    out.sort(function (a, b) { return a.s - b.s || (b.e - b.s) - (a.e - a.s); });
    var keep = [];
    out.forEach(function (h) { var last = keep[keep.length - 1]; if (last && h.s < last.e) return; keep.push(h); });
    return keep;
  }

  // ---------- value cleaners ----------
  function digitsFix(s) {
    return String(s).replace(/(?<=\d)[Oo](?=\d|\b)|(?<=\b)[Oo](?=\d)/g, '0').replace(/(?<=\d)[lI|](?=\d|\b)|(?<=\b)[lI|](?=\d)/g, '1').replace(/(?<=\d),(?=\d{1,2}\b)/g, '.');
  }
  function numOf(raw) {
    var s = digitsFix(String(raw || '').trim());
    if (/^[Oo]$/.test(s)) s = '0';
    var m = /(\d+(?:\.\d+)?)/.exec(s); return m ? { n: parseFloat(m[1]), mins: /\bmin/i.test(s) } : null;
  }
  var MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
  function iso(y, m, d) { return y + '-' + (m < 10 ? '0' : '') + m + '-' + (d < 10 ? '0' : '') + d; }
  function validDate(y, m, d) { if (m < 1 || m > 12 || d < 1 || d > 31 || y < 2000 || y > 2100) return false; var t = new Date(y, m - 1, d); return t.getMonth() === m - 1 && t.getDate() === d; }
  function parseDate(raw, today) {
    var s = digitsFix(String(raw || '')), m, t0 = today || new Date();
    if ((m = /\b(20\d\d)\s*[-\/.]\s*(\d{1,2})\s*[-\/.]\s*(\d{1,2})\b/.exec(s)) && validDate(+m[1], +m[2], +m[3])) return { value: iso(+m[1], +m[2], +m[3]) };
    if ((m = /\b(\d{1,2})\s*[-\/. ]\s*([A-Za-z]{3,9})\.?\s*[-\/., ]\s*(20\d\d|\d\d)\b/.exec(s)) && MON[m[2].slice(0, 4).toLowerCase()] || (m && MON[m[2].slice(0, 3).toLowerCase()])) {
      var mo = MON[m[2].slice(0, 4).toLowerCase()] || MON[m[2].slice(0, 3).toLowerCase()], yy = +m[3] < 100 ? 2000 + +m[3] : +m[3];
      if (validDate(yy, mo, +m[1])) return { value: iso(yy, mo, +m[1]) };
    }
    if ((m = /\b([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?\s*,?\s*(20\d\d|\d\d)\b/.exec(s)) && (MON[m[1].slice(0, 4).toLowerCase()] || MON[m[1].slice(0, 3).toLowerCase()])) {
      var mo2 = MON[m[1].slice(0, 4).toLowerCase()] || MON[m[1].slice(0, 3).toLowerCase()], y2 = +m[3] < 100 ? 2000 + +m[3] : +m[3];
      if (validDate(y2, mo2, +m[2])) return { value: iso(y2, mo2, +m[2]) };
    }
    if ((m = /\b(\d{1,2})\s*[\/.\-]\s*(\d{1,2})\s*[\/.\-]\s*(20\d\d|\d\d)\b/.exec(s))) {
      var a = +m[1], b = +m[2], y = +m[3] < 100 ? 2000 + +m[3] : +m[3];
      var dm = validDate(y, b, a), md = validDate(y, a, b);
      if (a > 12 && dm) return { value: iso(y, b, a) };
      if (b > 12 && md) return { value: iso(y, a, b) };
      if (dm && md) {
        if (a === b) return { value: iso(y, a, b) };
        // both readings are real dates: take the one that is not in the future and nearest to today, and ask the driver to check
        var cands = [[iso(y, b, a), new Date(y, b - 1, a)], [iso(y, a, b), new Date(y, a - 1, b)]].filter(function (c) { return c[1] <= new Date(t0.getTime() + 864e5); });
        cands.sort(function (p, q) { return Math.abs(t0 - p[1]) - Math.abs(t0 - q[1]); });
        return { value: (cands[0] || [iso(y, a, b)])[0], flag: 'check', note: 'day/month order is unclear' };
      }
      if (md) return { value: iso(y, a, b) };
      if (dm) return { value: iso(y, b, a) };
    }
    return null;
  }
  var LSD = /(?:\b\d{3}\s*\/\s*)?\b(\d{1,2})\s*-\s*(\d{1,2})\s*-\s*(\d{2,3})\s*-\s*(\d{1,2})\s*W\s*([1-6])\b(?:\s*\/\s*\d{2}\b)?/ig;
  function lsdsIn(s) {
    var out = [], m; LSD.lastIndex = 0;
    while ((m = LSD.exec(s))) out.push(m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0') + '-' + m[3].padStart(3, '0') + '-' + m[4].padStart(2, '0') + 'W' + m[5]);
    return out;
  }
  var PRODUCT_WORDS = [
    [/produced\s+water|prod\.?\s*water/i, 'Produced water'], [/fresh\s*water/i, 'Fresh water'], [/flow\s*back/i, 'Flowback'], [/crude/i, 'Crude oil'], [/condensate/i, 'Condensate'],
    [/emulsion/i, 'Emulsion'], [/drilling\s+(?:fluid|mud)|\bmud\b/i, 'Drilling fluid / mud'], [/sludge/i, 'Sludge'], [/rinse/i, 'Rinse water'], [/salt\s*water/i, 'Salt water'], [/brine/i, 'Brine'], [/slop/i, 'Slop oil']
  ];

  // ---------- Nordic Energy combination waybill / bill of lading ----------
  function isWaybill(text) {
    var t = String(text || '');
    // Header words are often mangled (NORDIC ENERGY → "MIN EVEREY CANADA CORE", BILL OF LADING missing).
    var header = /combination\s+waybill|bill\s*of\s*lading|nordic\s+energy|\bwaybill\b/i.test(t)
      || /evere?y\s+canada\s+cor|energy\s+canada\s+cor/i.test(t);
    var party = /received\s*from|delivered\s*to/i.test(t);
    var marks = [/total\s*hrs/i, /non\s*-?\s*regu[li1]at/i, /trailer\s*no\.?/i, /24\s*HR\s+CONTACT/i, /7210\s*71/i, /canary\s*-?\s*compressor/i, /afe\s*stamp/i]
      .filter(function (re) { return re.test(t); }).length;
    if (header && (party || marks >= 2)) return true;
    if (party && marks >= 3) return true;
    return false;
  }
  function uniqueKnown(raw, known) {
    var k = nameKey(raw); if (!k || !known || !known.length) return null;
    var i, kk, exact = [], pref = [];
    for (i = 0; i < known.length; i++) {
      kk = nameKey(known[i]); if (!kk) continue;
      if (kk === k) exact.push(known[i]);
      else if (kk.indexOf(k + ' ') === 0) pref.push(known[i]);
    }
    if (exact.length === 1) return { value: exact[0], how: 'exact' };
    if (!exact.length && pref.length === 1) return { value: pref[0], how: 'contains' };
    return null;
  }
  function waybillUnit(raw) {
    var s = String(raw || '').toUpperCase().replace(/[^A-Z0-9\-]/g, '');
    if (!s) return null;
    var m = /^([A-Z]{1,3}-?\d{2,4}|\d{2,4})$/.exec(s);
    return m ? m[1] : null;
  }
  function parseWaybill(lines, text, ctx) {
    if (!isWaybill(text)) return null;
    ctx = ctx || {};
    var out = {}, today = ctx.today, known = ctx.customers || [], joined = text;
    function put(k, v) { if (v && v.value != null && v.value !== '' && !out[k]) out[k] = v; }

    // Ticket # is printed at the top right, usually with no "Ticket #" label.
    (function () {
      var top = lines.slice(0, 10).map(function (L) { return L.text; }).join(' ');
      var skip = /physical\s+address|mailing\s+address|dispatch|office|county|grande\s+prairie|#\s*\d{2,3}\s*-/i;
      var nums = [], i, L, m, re = /\b(\d{5,6})\b/g;
      for (i = 0; i < Math.min(lines.length, 10); i++) {
        L = lines[i];
        if (skip.test(L.text) && !/waybill|bill of lading|nordic/i.test(L.text)) continue;
        re.lastIndex = 0;
        while ((m = re.exec(L.text))) {
          if (/^(20\d{2,3})$/.test(m[1])) continue; // 2026, or OCR '20726' for the year
          if (/^7210/.test(m[1])) continue; // street number in the Nordic address
          nums.push(m[1]);
        }
      }
      if (nums.length === 1) put('ticket_number', { value: nums[0] });
      else if (nums.length) {
        var six = nums.filter(function (n) { return n.length === 6 && !/^7210/.test(n) && !/^20\d{2,3}$/.test(n); });
        var uniq6 = six.filter(function (n, i, a) { return a.indexOf(n) === i; });
        if (uniq6.length === 1) { put('ticket_number', { value: uniq6[0] }); return; }
        // Prefer a number on a short line or next to WAYBILL.
        var best = null;
        for (i = 0; i < Math.min(lines.length, 10); i++) {
          if (/waybill|bill of lading/i.test(lines[i].text) || (lines[i].text.replace(/\s/g, '').length <= 8 && /\b\d{5,6}\b/.test(lines[i].text))) {
            m = lines[i].text.match(/\b(\d{5,6})\b/);
            if (m && !/^7210/.test(m[1]) && !/^20\d{2,3}$/.test(m[1])) { best = m[1]; break; }
          }
        }
        if (best) put('ticket_number', { value: best });
      }
    })();

    // Date, often "Nov 8" plus a boxed year "20 26".
    (function () {
      var d = parseDate(joined, today);
      if (d) { put('ticket_date', d); return; }
      var m = /\bDate\b[\s.:]*([A-Za-z]{3,9})[\s.,]+(\d{1,2})\b[\s\S]{0,48}?(?:20\s*)?(\d{2})\b/i.exec(joined);
      if (m) {
        var mo = MON[m[1].slice(0, 4).toLowerCase()] || MON[m[1].slice(0, 3).toLowerCase()];
        var y = +m[3] < 100 ? 2000 + +m[3] : +m[3];
        if (mo && validDate(y, mo, +m[2])) put('ticket_date', { value: iso(y, mo, +m[2]) });
      }
    })();

    // Truck No. / Trailer No.
    (function () {
      var mt = /Truck\s*No\.?\s*[:.\s]*([A-Za-z]{0,3}\s*-?\s*\d{2,4})/i.exec(joined);
      var u = mt && waybillUnit(mt[1]);
      if (u) put('truck', { value: u });
      var mr = /Trailer\s*No\.?\s*[:.\s]*([A-Za-z]{0,3}\s*-?\s*\d{2,4})/i.exec(joined);
      u = mr && waybillUnit(mr[1]);
      if (u) put('trailer', { value: u });
    })();

    // Driver name (admin can map this to the driver picker).
    (function () {
      var m = /\bDriver\b[:.\s]*([A-Za-z][A-Za-z'\-]+(?:\s+[A-Za-z][A-Za-z'\-]+)?)/i.exec(joined);
      if (!m) return;
      var name = m[1].replace(/\s+/g, ' ').trim();
      if (name.length < 3 || /^(contact|received|truck|trailer|date|product|district)\b/i.test(name)) return;
      var people = ctx.drivers || [], hit = uniqueKnown(name, people.map(function (p) { return p.name || p; }));
      put('driver', hit ? { value: hit.value, note: hit.how === 'exact' ? '' : 'matched to a driver on file' } : { value: name, flag: 'check', note: 'driver name from the ticket' });
    })();

    // Customer = Received From (not Delivered To). A loose "FROM" is only kept when it uniquely matches a known customer.
    (function () {
      var m = /RECEIVED\s*FROM\b[:.\s]*([A-Za-z][A-Za-z0-9 .&'\/-]{0,50})/i.exec(joined);
      var loose = false;
      if (!m) { m = /\bFROM\b[:.\s]*([A-Za-z][A-Za-z0-9 .&'\/-]{0,50})/i.exec(joined); loose = !!m; }
      if (!m) return;
      var raw = m[1].replace(/\b(LSD|Contact|AFE|PRODUCT|UN)\b[\s\S]*/i, '').replace(/[\s,;:.\-]+$/, '').trim();
      if (raw.length < 2 || raw.length > 60 || !/[A-Za-z]{2}/.test(raw)) return;
      var nm = uniqueKnown(raw, known) || (!loose && nearest(raw, known));
      if (nm) put('customer', { value: nm.value, raw: raw, note: nm.how === 'exact' ? '' : 'matched to a customer you already use' });
      else if (!loose) put('customer', { value: raw, flag: 'check', note: 'new customer name' });
    })();

    // From LSD is in the Received From / LSD box; To LSD is written by the Delivered To / Signature box.
    (function () {
      var all = [], i, found, nearFrom = [], nearTo = [];
      lines.forEach(function (L, li) {
        lsdsIn(L.text).forEach(function (x) {
          all.push({ lsd: x, line: L.text, i: li });
        });
      });
      // Also try a looser LSD (missing spaces or lowercase w already handled).
      if (!all.length) {
        var loose = /(?:\bLSD\b[:.\s]*)?(\d{1,2})\s*[-–]\s*(\d{1,2})\s*[-–]\s*(\d{2,3})\s*[-–]\s*(\d{1,2})\s*W\s*([1-6])\b/ig, mm;
        while ((mm = loose.exec(digitsFix(joined)))) {
          all.push({ lsd: mm[1].padStart(2, '0') + '-' + mm[2].padStart(2, '0') + '-' + mm[3].padStart(3, '0') + '-' + mm[4].padStart(2, '0') + 'W' + mm[5], line: mm[0], i: -1 });
        }
      }
      all.forEach(function (x) {
        var around = x.line, prev = x.i > 0 ? lines[x.i - 1].text : '', next = x.i >= 0 && x.i + 1 < lines.length ? lines[x.i + 1].text : '';
        var blk = (prev + ' ' + around + ' ' + next);
        if (/\bLSD\b|received\s*from/i.test(blk) && !/delivered\s*to|signature/i.test(blk)) nearFrom.push(x);
        else if (/delivered\s*to|signature/i.test(blk)) nearTo.push(x);
      });
      if (nearFrom[0]) put('from_location', { value: nearFrom[0].lsd });
      if (nearTo[0] && (!nearFrom[0] || nearTo[0].lsd !== nearFrom[0].lsd)) put('to_location', { value: nearTo[0].lsd });
      if (!out.from_location && all[0]) put('from_location', { value: all[0].lsd, flag: 'check', note: 'LSD found on the waybill' });
      if (!out.to_location && all[1] && all[1].lsd !== (out.from_location && out.from_location.value)) put('to_location', { value: all[1].lsd, flag: 'check', note: 'LSD found on the waybill' });
    })();

    // Product: prefer the handwritten commodity on the checked Non Regulated row; do not invent "Produced water".
    (function () {
      var line = '', i, L;
      for (i = 0; i < lines.length; i++) {
        L = lines[i].text;
        if (/non\s*-?\s*regu[li1]at/i.test(L)) { line = L; break; }
      }
      if (line) {
        var hand = line.replace(/.*non\s*-?\s*regu[li1]ated\s*product\s*[-:]?\s*/i, '').replace(/\s+\d+(?:\.\d+)?\s*$/, '').replace(/qty\.?\s*m.*/i, '').trim();
        if (/non\s*b\.?\s*w\.?\s*water/i.test(line) || /non\s*b\.?\s*w\.?\s*water/i.test(hand)) {
          put('product', { value: 'non BW water', flag: 'check', note: 'handwritten commodity on the checked row' });
        } else if (hand && /water/i.test(hand) && hand.length >= 4 && hand.length <= 40 && !/class|shipping|properly|dangerous/i.test(hand)) {
          put('product', { value: hand, flag: 'check', note: 'handwritten commodity on the checked row' });
        }
      }
    })();

    // Qty m³, often at the end of the Non Regulated Product row.
    (function () {
      var i, L, m, n;
      for (i = 0; i < lines.length; i++) {
        L = lines[i].text;
        if (/non\s*-?\s*regu[li1]at|qty\.?\s*m/i.test(L)) {
          m = L.match(/(\d+(?:\.\d+)?)\s*[\]\)]?\s*$/);
          if (!m) m = L.match(/(\d+(?:\.\d+)?)\s*(?:m\s*[3³])?\s*$/i);
          // "yor Py Wate 2 28" — take the last number in range
          if (!m) {
            var alln = L.match(/\d+(?:\.\d+)?/g) || [];
            if (alln.length) m = [null, alln[alln.length - 1]];
          }
          if (m) { n = +m[1]; if (n >= 0.01 && n <= 1000 && n !== 3 && n !== 6.1) { put('volume_m3', { value: n }); return; } }
        }
      }
    })();

    // Wait time / chain-ups: only a labeled billing field. Never the Hazards checklist "Chains" box.
    (function () {
      var m = /WAIT(?:ING)?(?:\s*(?:TIME|HRS?|HOURS?))\b[:.\s]*(\d+(?:\.\d+)?)(\s*min)?/i.exec(joined);
      if (!m) return;
      var n = +m[1];
      if (m[2]) n = Math.round(n / 60 * 100) / 100;
      if (n >= 0 && n <= 48) put('wait_hours', { value: n, flag: 'check', note: 'wait time from the ticket' });
    })();
    (function () {
      // Require "chain-up(s)" — not the Hazards checklist label "Chains".
      var i, L, m, n;
      for (i = 0; i < lines.length; i++) {
        L = lines[i].text;
        m = /CHAIN[\s\-]*UPS?\b[:.\s#]*(\d+)\b/i.exec(L);
        if (!m) continue;
        n = +m[1];
        if (n >= 0 && n <= 20) { put('chain_ups', { value: n, flag: 'check', note: 'chain-ups from the ticket' }); return; }
      }
    })();
    // Total Hrs is always handwritten on these waybills and is frequently misread (6 → 4). Leave it blank for the driver.
    (function () { return; })();

    // Task / description of work → notes, only when the writing is readable.
    (function () {
      var m = /TASK\s*\/?\s*DESCRIPTION(?:\s+OF\s+WORK)?\s*[:.\s]*([^\n]+(?:\n[^\n]+){0,2})/i.exec(joined);
      if (!m) return;
      var raw = m[1].replace(/\b(TOTAL(?:\s+AMOUNT)?|GST|HST|HAZARDS|AMOUNT|RATE|24\s*HR\s+CONTACT|CONTACT\s+NUMBER)\b[\s\S]*/i, '').replace(/\s+/g, ' ').trim();
      raw = raw.replace(/^[^A-Za-z0-9]+/, '').replace(/[\s,;:.\-]+$/, '');
      if (/\d{3}[-.\s]?\d{3}[-.\s]?\d{4}/.test(raw)) return;
      var words = raw.split(/\s+/).filter(function (w) { return /[A-Za-z]{3,}/.test(w); });
      var real = words.filter(function (w) { return /[aeiouy]/i.test(w) && !/^[A-Z]{4,}$/.test(w); });
      if (real.length >= 4 && raw.length >= 16 && raw.length <= 240 && !/odometer|highway|working alone/i.test(raw)) {
        put('notes', { value: raw, flag: 'check', note: 'task / description of work' });
      }
    })();

    return out;
  }

  // ---------- main parser ----------
  // input: string, or { text, lines:[{ text, words:[{ text, conf, bbox:{x0,y0,x1,y1} }] }] }   ctx: { customers, locations, products, today }
  function parse(input, ctx) {
    ctx = ctx || {};
    var rawLines = [];
    if (input && input.lines && input.lines.length) {
      input.lines.forEach(function (l) { var t = normLine(l.text); if (t) rawLines.push({ text: t, words: (l.words || []).filter(function (w) { return w.bbox; }), conf: avgConf(l.words) }); });
    } else {
      String(typeof input === 'string' ? input : (input && input.text) || '').split(/\r?\n/).forEach(function (t) { t = normLine(t); if (t) rawLines.push({ text: t, words: [], conf: null }); });
    }
    var lines = rawLines;
    lines.forEach(function (L) { L.hits = hitsIn(L.text); placeWords(L); });

    var cand = {};   // key -> [{ raw, conf, line }]
    function add(key, raw, L) { raw = String(raw || '').trim(); if (!raw) return; (cand[key] = cand[key] || []).push({ raw: raw, conf: L.conf, line: L.text }); }

    lines.forEach(function (L, li) {
      L.hits.forEach(function (h, hi) {
        var next = L.hits[hi + 1], val = L.text.slice(h.e, next ? next.s : L.text.length).trim();
        val = val.replace(/\s{3,}.*$/, function (m) { return m; });   // keep: wide gaps are handled by the next label / validators
        if (val && !/^[\s:._\-=]+$/.test(val)) { add(h.key, val.replace(/\s{2,}.*$/, ''), L); return; }
        // label with nothing after it: the value sits below it (boxed forms) — use word positions if we have them, else the next line's matching column
        var below = valueBelow(lines, li, hi);
        if (below) add(h.key, below, L);
      });
    });

    var out = {}, today = ctx.today || new Date();
    function put(key, v) { if (v && v.value !== '' && v.value != null && !out[key]) out[key] = v; }
    function first(key, fn) {
      var list = cand[key] || [];
      for (var i = 0; i < list.length; i++) { var r = fn(list[i].raw, list[i]); if (r) { if (list[i].conf != null && list[i].conf < 60 && !r.flag) { r.flag = 'check'; r.note = 'hard to read'; } r.from = list[i].line; return r; } }
      return null;
    }

    // ticket number
    put('ticket_number', first('ticket', function (raw) {
      var m = /^[#:\s]*([A-Za-z0-9][A-Za-z0-9\-\/#]{2,19})\b/.exec(raw);
      if (!m || !/\d/.test(m[1]) || hitsIn(raw).length && hitsIn(raw)[0].s === 0) return null;
      if (/^(20\d\d)-\d\d-\d\d$/.test(m[1])) return null;
      return { value: m[1].replace(/^#/, '') };
    }));
    // date
    put('ticket_date', first('date', function (raw) { return parseDate(raw, today); }));
    if (!out.ticket_date) { for (var i = 0; i < lines.length && !out.ticket_date; i++) { var d0 = parseDate(lines[i].text, today); if (d0) { d0.flag = d0.flag || 'check'; d0.note = d0.note || 'date found without a label'; d0.from = lines[i].text; out.ticket_date = d0; } } }
    // customer
    var known = ctx.customers || [];
    put('customer', first('customer', function (raw) {
      raw = raw.replace(/^[^A-Za-z0-9]+/, '').replace(/[\s,;:.\-]+$/, '').replace(/\s{2,}.*$/, '');
      if (raw.length < 2 || raw.length > 60 || !/[A-Za-z]{2}/.test(raw) || hitsIn(raw).length && hitsIn(raw)[0].s === 0) return null;
      var nm = nearest(raw, known);
      return nm ? { value: nm.value, raw: raw, note: nm.how === 'exact' ? '' : 'matched to a customer you already use' } : { value: raw, flag: 'check', note: 'new customer name' };
    }));
    if (!out.customer && known.length) {
      var all = nameKey(lines.map(function (l) { return l.text; }).join(' ')), bestC = null;
      known.forEach(function (c) { var k = nameKey(c); if (k.length >= 4 && (' ' + all + ' ').indexOf(' ' + k + ' ') >= 0 && (!bestC || k.length > nameKey(bestC).length)) bestC = c; });
      if (bestC) out.customer = { value: bestC, flag: 'check', note: 'customer name found without a label' };
    }
    // AFE / PO
    put('po_afe', first('po', function (raw) {
      var m = /^[#:\s]*((?:AFE|PO)?[\s#\-]*[A-Za-z0-9][A-Za-z0-9\-\/]{2,19}(?:\s+\d{2,10})?)/i.exec(raw);
      if (!m || !/\d/.test(m[1])) return null;
      return { value: m[1].trim().replace(/\s{2,}/g, ' ') };
    }));
    // from / to (LSDs are normalised; facility names are matched to places you already use)
    var places = ctx.locations || [];
    function place(raw) {
      var l = lsdsIn(raw);
      if (l.length) { var q = l[0].split(/[-W]/).map(Number); return (q[0] < 1 || q[0] > 16 || q[1] < 1 || q[1] > 36 || q[2] < 1 || q[2] > 126 || q[3] < 1 || q[3] > 30) ? { value: l[0], flag: 'check', note: 'the LSD looks wrong — check each digit' } : { value: l[0] }; }
      raw = raw.replace(/^[^A-Za-z0-9]+/, '').replace(/[\s,;:.\-]+$/, '').replace(/\s{2,}.*$/, '');
      if (!raw || raw.length > 60 || !/[A-Za-z0-9]/.test(raw) || hitsIn(raw).length && hitsIn(raw)[0].s === 0) return null;
      if (/^\d{1,2}$/.test(raw)) return null;
      var nm = nearest(raw, places);
      return nm ? { value: nm.value, raw: raw, note: nm.how === 'exact' ? '' : 'matched to a place you already use' } : { value: raw, flag: raw.length > 3 ? 'check' : undefined, note: 'new place name' };
    }
    put('from_location', first('from', place)); put('to_location', first('to', place));
    if (!out.from_location && !out.to_location) {
      var found = []; lines.forEach(function (L) { lsdsIn(L.text).forEach(function (x) { found.push([x, L.text]); }); });
      if (found[0]) out.from_location = { value: found[0][0], flag: 'check', note: 'LSD found without a label', from: found[0][1] };
      if (found[1] && found[1][0] !== found[0][0]) out.to_location = { value: found[1][0], flag: 'check', note: 'LSD found without a label', from: found[1][1] };
    }
    // product
    var prods = ctx.products || [];
    put('product', first('product', function (raw) {
      raw = raw.replace(/^[^A-Za-z0-9]+/, '').replace(/[\s,;:.\-]+$/, '').replace(/\s{2,}.*$/, '');
      if (raw.length < 3 || raw.length > 40 || !/[A-Za-z]{3}/.test(raw) || hitsIn(raw).length && hitsIn(raw)[0].s === 0) return null;
      for (var i = 0; i < PRODUCT_WORDS.length; i++) if (PRODUCT_WORDS[i][0].test(raw)) { var nm0 = nearest(PRODUCT_WORDS[i][1], prods); return { value: nm0 ? nm0.value : PRODUCT_WORDS[i][1], raw: raw }; }
      var nm = nearest(raw, prods);
      return nm ? { value: nm.value, raw: raw, note: nm.how === 'exact' ? '' : 'matched to a product you already use' } : { value: raw, flag: 'check', note: 'new product name' };
    }));
    if (!out.product) {
      var whole = lines.map(function (l) { return l.text; }).join('\n');
      for (var pi = 0; pi < PRODUCT_WORDS.length; pi++) if (PRODUCT_WORDS[pi][0].test(whole)) { var nm1 = nearest(PRODUCT_WORDS[pi][1], prods); out.product = { value: nm1 ? nm1.value : PRODUCT_WORDS[pi][1], flag: 'check', note: 'fluid found without a label' }; break; }
    }
    // numbers
    function numField(key, lo, hi, intOnly, extra) {
      var r = first(key, function (raw) {
        var n = numOf(raw); if (!n) return null;
        var v = n.n; if (extra && extra.mins && n.mins) v = Math.round(v / 60 * 100) / 100;
        if (v < lo || v > hi) return null;
        if (intOnly) { if (v !== Math.floor(v)) return null; }
        return { value: v };
      });
      return r;
    }
    put('volume_m3', numField('volume', 0.01, 1000, false));
    if (!out.volume_m3) { var vm; for (var vi = 0; vi < lines.length && !out.volume_m3; vi++) { vm = /(\d+(?:\.\d+)?)\s*(?:m\s*[3³]|cu\.?\s*m|cubic)/i.exec(digitsFix(lines[vi].text)); if (vm && +vm[1] > 0 && +vm[1] <= 1000) out.volume_m3 = { value: +vm[1], flag: 'check', note: 'volume found without a label', from: lines[vi].text }; } }
    put('hours', numField('hours', 0, 48, false));
    put('wait_hours', numField('wait', 0, 48, false, { mins: true }));
    put('chain_ups', numField('chain', 0, 20, true));
    put('axles', numField('axles', 1, 20, true));
    if (!out.axles) { for (var ai = 0; ai < lines.length && !out.axles; ai++) { var am = /\b(\d{1,2})\s*-?\s*axles?\b/i.exec(lines[ai].text); if (am && +am[1] >= 1 && +am[1] <= 20) out.axles = { value: +am[1], flag: 'check', note: 'axle count found without a label', from: lines[ai].text }; } }
    var wb = parseWaybill(lines, lines.map(function (L) { return L.text; }).join('\n'), ctx);
    if (wb) {
      ['ticket_number', 'ticket_date', 'customer', 'from_location', 'to_location', 'product', 'volume_m3', 'hours', 'notes', 'truck', 'trailer', 'driver', 'wait_hours', 'chain_ups', 'axles', 'po_afe'].forEach(function (k) {
        if (wb[k]) out[k] = wb[k];
        else delete out[k];
      });
    }
    return { fields: out, lines: lines.length };
  }
  function avgConf(words) { var w = (words || []).filter(function (x) { return typeof x.conf === 'number'; }); return w.length ? w.reduce(function (n, x) { return n + x.conf; }, 0) / w.length : null; }
  // attach a [x0,x1] to each label hit (and remember each word's char offsets)
  function placeWords(L) {
    if (!L.words.length) return;
    var cur = 0;
    L.words.forEach(function (w) { var i = L.text.indexOf(String(w.text).trim(), cur); w.cs = i; w.ce = i < 0 ? -1 : i + String(w.text).trim().length; if (i >= 0) cur = w.ce; });
    L.hits.forEach(function (h) {
      var ws = L.words.filter(function (w) { return w.cs >= 0 && w.cs < h.e && w.ce > h.s; });
      if (ws.length) { h.x0 = Math.min.apply(null, ws.map(function (w) { return w.bbox.x0; })); h.x1 = Math.max.apply(null, ws.map(function (w) { return w.bbox.x1; })); }
    });
  }
  // empty label: find the value below it
  function valueBelow(lines, li, hi) {
    var L = lines[li], h = L.hits[hi], nextHit = L.hits[hi + 1];
    var rowH = L.words.length ? L.words.reduce(function (n, w) { return Math.max(n, w.bbox.y1 - w.bbox.y0); }, 0) : 0;
    for (var k = li + 1; k < lines.length && k <= li + 2; k++) {
      var N = lines[k], txt;
      if (h.x0 != null && N.words.length) {
        var tol = Math.max(30, rowH * 1.2), right = nextHit && nextHit.x0 != null ? nextHit.x0 - Math.max(8, rowH * 0.3) : Infinity;
        var ws = N.words.filter(function (w) { return w.bbox.x0 >= h.x0 - tol && w.bbox.x0 < right; });
        if (!ws.length) continue;
        txt = ws.map(function (w) { return w.text; }).join(' ').trim();
      } else {
        var chunks = N.text.split(/\s{2,}/).filter(Boolean), idx = 0, i;
        for (i = 0; i < hi; i++) idx++;
        txt = L.hits.length > 1 ? chunks[idx] : chunks[0];
        if (!txt && k === li + 1) continue;
      }
      if (!txt) continue;
      var hh = hitsIn(txt); if (hh.length && hh[0].s === 0) return null;   // that line is another label row
      return txt;
    }
    return null;
  }

  // ---------- safety ticket / wallet-card parser ----------
  var SAFETY_TYPES = ['TDG (Transportation of Dangerous Goods)', 'WHMIS 2015', 'H2S Alive', 'Standard First Aid & CPR', 'Fall Protection', 'Ground Disturbance',
    'Confined Space', 'Air Brake (Q endorsement)', 'Common Safety Orientation (CSO)', 'Hours of Service (HOS)', 'Defensive Driving', 'Fire Extinguisher',
    'Commercial Vehicles (Load Securement / Weights & Dimensions)', 'Other'];
  var SAFETY_ALIASES = {
    'Petroleum Safety Training (PST)': 'Common Safety Orientation (CSO)', 'Petroleum Safety Training': 'Common Safety Orientation (CSO)', 'PST': 'Common Safety Orientation (CSO)',
    'Load Securement / Weights & Dimensions': 'Commercial Vehicles (Load Securement / Weights & Dimensions)', 'Load Securement (NSC Std 10)': 'Commercial Vehicles (Load Securement / Weights & Dimensions)',
    'Load Securement': 'Commercial Vehicles (Load Securement / Weights & Dimensions)', 'NSC Std 10': 'Commercial Vehicles (Load Securement / Weights & Dimensions)', 'NSC Standard 10': 'Commercial Vehicles (Load Securement / Weights & Dimensions)',
    'Weights & Dimensions': 'Commercial Vehicles (Load Securement / Weights & Dimensions)', 'Weights and Dimensions': 'Commercial Vehicles (Load Securement / Weights & Dimensions)',
    'Commercial Vehicles': 'Commercial Vehicles (Load Securement / Weights & Dimensions)', 'Commercial Vehicle': 'Commercial Vehicles (Load Securement / Weights & Dimensions)',
    'Comercial Vehicles': 'Commercial Vehicles (Load Securement / Weights & Dimensions)', 'Comercial Vehicle': 'Commercial Vehicles (Load Securement / Weights & Dimensions)'
  };
  // Suggested validity when the card only shows an issue date. WHMIS is often 3 years on the card even when a workplace uses a 1-year refresh.
  var SAFETY_MONTHS = { 'TDG (Transportation of Dangerous Goods)': 36, 'WHMIS 2015': 36, 'H2S Alive': 36, 'Standard First Aid & CPR': 36, 'Fall Protection': 36, 'Ground Disturbance': 36, 'Confined Space': 36, 'Common Safety Orientation (CSO)': 36 };
  var SAFETY_ISSUERS = [
    [/energy\s+safety\s+canada|\benform\b/i, 'Energy Safety Canada'],
    [/st\.?\s*john(?:'?s)?\s+ambulance/i, 'St. John Ambulance'],
    [/canadian\s+red\s+cross|\bred\s+cross\b/i, 'Canadian Red Cross'],
    [/\bworkhub\b/i, 'WorkHub'],
    [/alberta\s+construction\s+safety(?:\s+association)?|\bacsa\b/i, 'Alberta Construction Safety Association'],
    [/infrastructure\s+health\s*(?:and|&)\s*safety|\bihsa\b/i, 'Infrastructure Health & Safety Association'],
    [/heart\s*(?:and|&)\s*stroke/i, 'Heart & Stroke'],
    [/lifesaving\s+society/i, 'Lifesaving Society'],
    [/alberta\s+motor\s+transport|\bamta\b/i, 'Alberta Motor Transport Association'],
    [/bc\s+construction\s+safety/i, 'BC Construction Safety Alliance']
  ];
  var SAFETY_TYPE_PATTERNS = [
    [/wilderness\s+first\s+aid/i, 'Other', 'Wilderness First Aid'],
    [/company\s+orientation/i, 'Other', 'Company Orientation'],
    [/safe\s+driving\s+practices/i, 'Other', 'Safe Driving Practices'],
    [/\bfire\s+safety\b/i, 'Other', 'Fire Safety'],
    [/h\s*2\s*s(?:\s*alive)?|hydrogen\s+sulph?ide/i, 'H2S Alive'],
    [/transportation\s+of\s+dangerous\s+goods|\btdg\b/i, 'TDG (Transportation of Dangerous Goods)'],
    [/\bwhmis\s*2015\b|\bwhmis\b/i, 'WHMIS 2015'],
    [/standard\s+first\s+aid|first\s+aid\s*(?:and|&)\s*cpr|\bcpr(?:\s*and\s*|\s*\/\s*)(?:aed|first\s+aid)/i, 'Standard First Aid & CPR'],
    [/\bfirst\s+aid\b/i, 'Standard First Aid & CPR'],
    [/common\s+safety\s+orientation|\bcso\b|petroleum\s+safety\s+training|\bpst\b/i, 'Common Safety Orientation (CSO)'],
    [/hours\s+of\s+service|\bhos\b/i, 'Hours of Service (HOS)'],
    [/comercial\s+vehicles?|commercial\s+vehicles?|load\s+securement|weights?\s*(?:and|&)?\s*dimensions|nsc\s*(?:std\.?|standard)\s*10/i, 'Commercial Vehicles (Load Securement / Weights & Dimensions)'],
    [/confined\s+spaces?/i, 'Confined Space'],
    [/fall\s+protection/i, 'Fall Protection'],
    [/ground\s+disturbance/i, 'Ground Disturbance'],
    [/air\s+brakes?|\bq\s*endorsement/i, 'Air Brake (Q endorsement)'],
    [/defensive\s+driving/i, 'Defensive Driving'],
    [/fire\s+extinguisher/i, 'Fire Extinguisher']
  ];
  var ISSUE_LABEL = /\b(?:date\s+of\s+issue|date\s+issued|issued\s+on|issued\s+date|issue\s+date|completed(?:\s+on)?|completion\s+date|date\s+of\s+training|training\s+date|date\s+of\s+completion)\b|^issued\s*[:.\-]|\bissued\s+(?=\d|[A-Za-z]{3,}\s+\d)/i;
  var EXPIRY_LABEL = /\b(?:expir(?:y|es|ation)(?:\s+date)?|valid\s+(?:until|to|thru|through|till)|renew(?:al)?\s+(?:by|date)|recertif(?:y|ication)\s+by)\b/i;
  var NAME_LABEL = /^(?:name|holder(?:'s)?\s+name|issued\s+to|awarded\s+to|recipient|candidate|student|worker|employee|participant)\s*[:.\-]?\s*/i;
  var CERTIFY_NAME = /(?:this\s+is\s+to\s+certify\s+that|certificate\s+awarded\s+to|awarded\s+to|issued\s+to|presented\s+to)[ \t]+([A-Z][A-Za-z'.\-]+(?:[ \t]+[A-Z][A-Za-z'.\-]+){1,3})/i;
  var NUMBER_LABEL = /\b(?:certificate|cert\.?|card|ticket|registration|reg\.?|wallet\s*card|serial|id)\s*(?:no\.?|number|#|num\.?)?\s*[:.#]?\s*/i;
  var NUMBER_VALUE = /([A-Z]{1,8}\d?[A-Z]?(?:[-\s]?[A-Z0-9]{2,})+|\d{5,12}[A-Z]{0,3})/i;

  function safetyText(input) {
    if (input && typeof input === 'object') return String(input.text || (input.lines || []).map(function (l) { return l.text; }).join('\n'));
    return String(input || '');
  }
  function safetyLines(input) {
    if (input && input.lines && input.lines.length) return input.lines.map(function (l) { return normLine(l.text || ''); }).filter(Boolean);
    return safetyText(input).split(/\r?\n/).map(function (l) { return normLine(l); }).filter(Boolean);
  }
  function addMonthsIso(value, months) {
    var p = String(value).split('-'), y = +p[0], m = +p[1], d = +p[2];
    if (!y || !m || !d) return null;
    m += months; y += Math.floor((m - 1) / 12); m = ((m - 1) % 12) + 1;
    var last = new Date(y, m, 0).getDate(); if (d > last) d = last;
    return iso(y, m, d);
  }
  // Canadian wallet cards commonly use DD/MM/YYYY; when both orders are real dates, prefer day/month.
  function parseSafetyDate(raw, today) {
    var p = parseDate(raw, today); if (!p) return null;
    var s = digitsFix(String(raw || '')), m = /\b(\d{1,2})\s*[\/.\-]\s*(\d{1,2})\s*[\/.\-]\s*(20\d\d|\d\d)\b/.exec(s);
    if (p.flag === 'check' && m) {
      var a = +m[1], b = +m[2], y = +m[3] < 100 ? 2000 + +m[3] : +m[3];
      if (validDate(y, b, a) && a !== b) return { value: iso(y, b, a), flag: 'check', note: 'read as day/month/year (Canadian) — please check' };
    }
    return p;
  }
  function nameWords(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(/\s+/).filter(Boolean); }
  function namesLikelyMatch(a, b) {
    var A = nameWords(a), B = nameWords(b); if (!A.length || !B.length) return true;
    if (A.join(' ') === B.join(' ')) return true;
    if (A[A.length - 1] === B[B.length - 1] && (A[0] === B[0] || ratio(A.join(' '), B.join(' ')) >= 0.7)) return true;
    return ratio(A.join(' '), B.join(' ')) >= 0.78;
  }
  function looksLikePerson(s) {
    var t = String(s || '').replace(/[^A-Za-z' .\-]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!/^[A-Z][A-Za-z'.\-]+(?:\s+[A-Z][A-Za-z'.\-]+){1,3}$/.test(t)) return null;
    if (/\b(Certificate|Completion|Training|Safety|Canada|Alive|Ambulance|Orientation|Protection|Disturbance|Transportation|Dangerous|Goods|Standard|First|Aid)\b/i.test(t)) return null;
    return t;
  }
  function afterLabel(line, re) {
    var m = re.exec(line); if (!m) return '';
    return String(line).slice(m.index + m[0].length).replace(/^[:.\-\s]+/, '').trim();
  }
  function matchType(text, ctx) {
    var types = (ctx && ctx.types && ctx.types.length) ? ctx.types : SAFETY_TYPES;
    var aliases = (ctx && ctx.aliases) || SAFETY_ALIASES;
    var blob = ' ' + String(text || '').replace(/\s+/g, ' ') + ' ';
    var i, p, typ, title, names, n, re, hit;
    for (i = 0; i < SAFETY_TYPE_PATTERNS.length; i++) {
      p = SAFETY_TYPE_PATTERNS[i];
      if (p[0].test(blob)) {
        typ = p[1]; title = p[2] || '';
        if (typ !== 'Other' && types.indexOf(typ) < 0) typ = 'Other';
        return { type: typ, title: title || (typ === 'Other' ? '' : typ) };
      }
    }
    names = types.concat(Object.keys(aliases));
    for (i = 0; i < names.length; i++) {
      n = names[i]; if (n === 'Other' || n.length < 3) continue;
      re = new RegExp('\\b' + n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+') + '\\b', 'i');
      if (re.test(blob)) {
        typ = aliases[n] || n;
        if (types.indexOf(typ) < 0) typ = 'Other';
        return { type: typ, title: typ === 'Other' ? n : typ };
      }
    }
    hit = guessCourseTitle(safetyLines({ text: text }));
    return { type: 'Other', title: hit || '' };
  }
  function guessCourseTitle(lines) {
    var i, t, skip = /^(certificate|certification|of completion|wallet card|this is to certify|issued by|issued to|name|date|valid|expires?|energy safety|red cross|st\.? john)/i;
    for (i = 0; i < lines.length && i < 10; i++) {
      t = lines[i].replace(/^[^\w]+/, '').trim();
      if (t.length < 6 || t.length > 70 || skip.test(t) || parseDate(t) || /^\d/.test(t)) continue;
      if (/[A-Za-z]{4,}/.test(t) && !/www\.|@/.test(t)) return t.replace(/\s+/g, ' ');
    }
    return '';
  }
  function findIssuer(text) {
    var i, m;
    for (i = 0; i < SAFETY_ISSUERS.length; i++) { if (SAFETY_ISSUERS[i][0].test(text)) return SAFETY_ISSUERS[i][1]; }
    m = /issued\s+by\s*[:.\-]?\s*([A-Z][A-Za-z0-9&.' \-]{3,50})/i.exec(text);
    return m ? m[1].replace(/\s+/g, ' ').trim() : '';
  }
  function findNumber(lines, text) {
    var i, t, rest, m, skip = /\b(20\d{2}|issued|valid|expir|name|date)\b/i;
    for (i = 0; i < lines.length; i++) {
      t = lines[i];
      if (!NUMBER_LABEL.test(t) && !/\b(?:cert(?:ificate)?|card|ticket)\s*(?:#|no)/i.test(t)) continue;
      rest = afterLabel(t, NUMBER_LABEL) || t;
      m = NUMBER_VALUE.exec(rest);
      if (m && !skip.test(m[1]) && !parseDate(m[1])) return m[1].replace(/\s+/g, '').toUpperCase();
      if (lines[i + 1]) {
        m = NUMBER_VALUE.exec(lines[i + 1]);
        if (m && !skip.test(m[1]) && !parseDate(m[1])) return m[1].replace(/\s+/g, '').toUpperCase();
      }
    }
    m = /(?:certificate|cert\.?|card|ticket)\s*(?:no\.?|number|#)\s*[:.#]?\s*([A-Z0-9][A-Z0-9\-]{4,20})/i.exec(text);
    if (m && !parseDate(m[1])) return m[1].replace(/\s+/g, '').toUpperCase();
    return '';
  }
  function findHolder(lines, text) {
    var i, t, rest, person, m;
    m = CERTIFY_NAME.exec(text);
    if (m) { person = looksLikePerson(m[1]); if (person) return person; }
    for (i = 0; i < lines.length; i++) {
      t = lines[i];
      if (!NAME_LABEL.test(t) && !/^name\b/i.test(t)) continue;
      rest = afterLabel(t, NAME_LABEL) || afterLabel(t, /^name\s*[:.\-]?\s*/i);
      person = looksLikePerson(rest);
      if (person) return person;
      if (lines[i + 1]) { person = looksLikePerson(lines[i + 1]); if (person) return person; }
    }
    return '';
  }
  function findDates(lines, text, today) {
    var i, t, d, rest, issue = null, expiry = null, all = [];
    function take(raw, from) {
      var p = parseSafetyDate(raw, today); if (!p || !p.value) return null;
      return { value: p.value, flag: p.flag || '', note: p.note || '', from: from || raw };
    }
    for (i = 0; i < lines.length; i++) {
      t = lines[i];
      if (ISSUE_LABEL.test(t) && !issue) {
        rest = afterLabel(t, ISSUE_LABEL) || t;
        d = take(rest, t) || (lines[i + 1] ? take(lines[i + 1], lines[i + 1]) : null);
        if (d) issue = d;
      }
      if (EXPIRY_LABEL.test(t) && !expiry) {
        rest = afterLabel(t, EXPIRY_LABEL) || t;
        d = take(rest, t) || (lines[i + 1] ? take(lines[i + 1], lines[i + 1]) : null);
        if (d) expiry = d;
      }
    }
    if (!issue || !expiry) {
      for (i = 0; i < lines.length; i++) {
        d = take(lines[i], lines[i]);
        if (d && !all.some(function (x) { return x.value === d.value; })) all.push(d);
      }
      all.sort(function (a, b) { return a.value < b.value ? -1 : a.value > b.value ? 1 : 0; });
      if (!issue && !expiry && all.length >= 2) { issue = all[0]; expiry = all[all.length - 1]; }
      else if (!issue && !expiry && all.length === 1) {
        var todayIso = iso(today.getFullYear(), today.getMonth() + 1, today.getDate());
        if (all[0].value > todayIso) expiry = all[0]; else issue = all[0];
      } else {
        if (!issue && all.length) issue = all[0];
        if (!expiry && all.length > 1) expiry = all[all.length - 1];
      }
    }
    return { issued_on: issue, expires_on: expiry };
  }

  function parseSafety(input, ctx) {
    ctx = ctx || {};
    var today = ctx.today || new Date();
    var text = safetyText(input), lines = safetyLines(input), out = {}, warnings = [];
    var typ = matchType(text, ctx);
    if (typ.type) {
      out.ticket_type = { value: typ.type };
      if (typ.type === 'Other' && typ.title) out.title = { value: typ.title };
    }
    var issuer = findIssuer(text); if (issuer) out.issuer = { value: issuer };
    var num = findNumber(lines, text); if (num) out.ticket_number = { value: num };
    var holder = findHolder(lines, text);
    if (holder) {
      out.holder_name = { value: holder };
      if (ctx.workerName && !namesLikelyMatch(holder, ctx.workerName)) {
        out.holder_name.flag = 'mismatch';
        out.holder_name.note = 'name on the card is ' + holder;
        warnings.push('This card looks like it belongs to ' + holder + ', but this ticket is for ' + ctx.workerName + '.');
      }
    }
    var dates = findDates(lines, text, today);
    if (dates.issued_on) out.issued_on = { value: dates.issued_on.value, flag: dates.issued_on.flag, note: dates.issued_on.note };
    if (dates.expires_on) out.expires_on = { value: dates.expires_on.value, flag: dates.expires_on.flag, note: dates.expires_on.note };
    if (out.issued_on && !out.expires_on) {
      var monthsMap = (ctx && ctx.validityMonths) || SAFETY_MONTHS;
      var mo = monthsMap[typ.type];
      var est = mo ? addMonthsIso(out.issued_on.value, mo) : null;
      if (est) {
        out.expires_on = { value: est, flag: 'estimated', note: 'estimated from the issue date (' + (mo / 12) + ' year' + (mo > 12 ? 's' : '') + ') — please check' };
      }
    }
    return { fields: out, warnings: warnings, text: text };
  }

  function isPdfFile(file) { return !!(file && (file.type === 'application/pdf' || /\.pdf$/i.test(file.name || ''))); }
  function pdfUnescape(s) {
    return String(s || '').replace(/\\n/g, '\n').replace(/\\r/g, '').replace(/\\t/g, ' ').replace(/\\\(/g, '(').replace(/\\\)/g, ')').replace(/\\\\/g, '\\');
  }
  function pdfTextFromBytes(bytes) {
    var s = '', i, out = [], m, inner, line, re, re2, r3, mm;
    for (i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i] & 0xff);
    re = /\(((?:\\.|[^\\)])*)\)\s*Tj/g;
    while ((m = re.exec(s))) out.push(pdfUnescape(m[1]));
    re2 = /\[([\s\S]*?)\]\s*TJ/g;
    while ((m = re2.exec(s))) {
      inner = m[1]; r3 = /\(((?:\\.|[^\\)])*)\)/g; line = '';
      while ((mm = r3.exec(inner))) line += pdfUnescape(mm[1]);
      if (line) out.push(line);
    }
    return out.join('\n').replace(/[^\S\n]+/g, ' ').trim();
  }
  function pdfText(file) {
    var read = file && file.arrayBuffer ? file.arrayBuffer() : Promise.reject(new Error('Could not read that PDF'));
    return read.then(function (ab) { return pdfTextFromBytes(new Uint8Array(ab)); });
  }

  // ---------- image preparation (browser) ----------
  function loadBitmap(file) {
    if (root.createImageBitmap) return root.createImageBitmap(file).catch(function () { return viaImage(file); });
    return viaImage(file);
  }
  function viaImage(file) {
    return new Promise(function (res, rej) {
      var url = URL.createObjectURL(file), img = new Image();
      img.onload = function () { URL.revokeObjectURL(url); res(img); };
      img.onerror = function () { URL.revokeObjectURL(url); rej(new Error('Could not read that photo')); };
      img.src = url;
    });
  }
  // grey, even out shadows (divide by a blurred copy of the page), stretch contrast; long side ~2000 px
  function prepare(bmp, turns) {
    var w0 = bmp.width || bmp.naturalWidth, h0 = bmp.height || bmp.naturalHeight, sc = Math.min(2.2, 2000 / Math.max(w0, h0));
    var w = Math.max(1, Math.round(w0 * sc)), h = Math.max(1, Math.round(h0 * sc));
    var c = document.createElement('canvas'), q = (turns || 0) % 2;
    c.width = q ? h : w; c.height = q ? w : h;
    var g = c.getContext('2d', { willReadFrequently: true });
    g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
    g.save(); g.translate(c.width / 2, c.height / 2); g.rotate((turns || 0) * Math.PI / 2); g.drawImage(bmp, -w / 2, -h / 2, w, h); g.restore();
    var img = g.getImageData(0, 0, c.width, c.height), d = img.data, n = c.width * c.height, i, gray = new Float32Array(n);
    for (i = 0; i < n; i++) gray[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
    var f = 8, sw = Math.ceil(c.width / f), sh = Math.ceil(c.height / f), small = new Float32Array(sw * sh), x, y, cnt;
    for (y = 0; y < sh; y++) for (x = 0; x < sw; x++) {
      var s = 0; cnt = 0;
      for (var yy = y * f; yy < Math.min(c.height, y * f + f); yy += 2) for (var xx = x * f; xx < Math.min(c.width, x * f + f); xx += 2) { s += gray[yy * c.width + xx]; cnt++; }
      small[y * sw + x] = s / Math.max(1, cnt);
    }
    var tmp = new Float32Array(sw * sh), R = 6, acc, k;
    for (y = 0; y < sh; y++) for (x = 0; x < sw; x++) { acc = 0; cnt = 0; for (k = -R; k <= R; k++) { var xx2 = x + k; if (xx2 >= 0 && xx2 < sw) { acc += small[y * sw + xx2]; cnt++; } } tmp[y * sw + x] = acc / cnt; }
    for (y = 0; y < sh; y++) for (x = 0; x < sw; x++) { acc = 0; cnt = 0; for (k = -R; k <= R; k++) { var yy2 = y + k; if (yy2 >= 0 && yy2 < sh) { acc += tmp[yy2 * sw + x]; cnt++; } } small[y * sw + x] = acc / cnt; }
    var hist = new Uint32Array(256);
    for (y = 0; y < c.height; y++) for (x = 0; x < c.width; x++) {
      var bx = Math.min(sw - 1, x / f | 0), by = Math.min(sh - 1, y / f | 0), bg = Math.max(30, small[by * sw + bx]);
      var v = Math.max(0, Math.min(255, gray[y * c.width + x] / bg * 235)); gray[y * c.width + x] = v; hist[v | 0]++;
    }
    var lo = 0, hi = 255, a = 0; while (lo < 255 && (a += hist[lo]) < n * 0.01) lo++;
    a = 0; while (hi > 0 && (a += hist[hi]) < n * 0.005) hi--;
    if (hi - lo < 40) { lo = 0; hi = 255; }
    for (i = 0; i < n; i++) { var o = Math.max(0, Math.min(255, (gray[i] - lo) / (hi - lo) * 255)); d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = o; d[i * 4 + 3] = 255; }
    g.putImageData(img, 0, 0);
    return c;
  }

  // ---------- Tesseract worker (lazy, local files) ----------
  var base = null, workerP = null, idleT = null, onProg = null;
  function baseUrl() {
    if (base) return base;
    var s = document.querySelector('script[src*="js/ocr.js"]');
    base = new URL('vendor/ocr/', s ? s.src : location.href).href;
    return base;
  }
  function loadScript(src) {
    return new Promise(function (res, rej) { var s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = function () { rej(new Error('Could not load the photo reader. Connect once so it can download, then try again.')); }; document.head.appendChild(s); });
  }
  function getWorker() {
    clearTimeout(idleT);
    if (workerP) return workerP;
    var b = baseUrl();
    workerP = (root.Tesseract ? Promise.resolve() : loadScript(b + 'tesseract.min.js')).then(function () {
      return root.Tesseract.createWorker('eng', 1, {
        workerPath: b + 'worker.min.js', corePath: b, langPath: b, gzip: true, cacheMethod: 'none', workerBlobURL: false,
        logger: function (m) { if (onProg && m && m.status === 'recognizing text') onProg(m.progress || 0); }
      });
    }).then(function (w) { return w.setParameters({ tessedit_pageseg_mode: '6', preserve_interword_spaces: '1' }).then(function () { return w; }); })
      .catch(function (e) { workerP = null; throw e; });
    return workerP;
  }
  function releaseSoon() { clearTimeout(idleT); idleT = setTimeout(function () { if (!workerP) return; var p = workerP; workerP = null; p.then(function (w) { return w.terminate(); }).catch(function () { }); }, 60000); }
  function recognize(canvas) {
    return getWorker().then(function (w) { return w.recognize(canvas, {}, { blocks: true, text: true }); }).then(function (r) {
      var d = r.data || {};
      return { text: d.text || '', lines: (d.lines || []).map(function (l) { return { text: String(l.text || '').replace(/\n$/, ''), words: (l.words || []).map(function (w) { return { text: w.text, conf: w.confidence, bbox: w.bbox }; }) }; }) };
    });
  }
  // scan(file, ctx, onProgress) -> { fields, lines, turns }   (tries the photo sideways only when the first read finds almost nothing)
  function scanWith(parser, file, ctx, progress) {
    onProg = progress || null;
    var tries = [0, 1, 3], best = null;
    return loadBitmap(file).then(function (bmp) {
      function attempt(i) {
        if (i >= tries.length) return best;
        if (progress) progress(0, i);
        return recognize(prepare(bmp, tries[i])).then(function (ocr) {
          var r = parser(ocr, ctx); r.turns = tries[i]; r.text = ocr.text; r.raw = ocr;
          if (!best || Object.keys(r.fields).length > Object.keys(best.fields).length) best = r;
          if (Object.keys(best.fields).length >= 3) return best;
          return attempt(i + 1);
        });
      }
      return attempt(0);
    }).then(function (r) { releaseSoon(); return r; }, function (e) { releaseSoon(); throw e; });
  }
  function scan(file, ctx, progress) { return scanWith(parse, file, ctx, progress); }
  function scanSafety(file, ctx, progress) {
    if (isPdfFile(file)) {
      return pdfText(file).then(function (text) {
        var r = parseSafety(text, ctx);
        r.text = text; r.pdf = true;
        if (!text || text.replace(/\s+/g, '').length < 20) r.pdfUnreadable = true;
        return r;
      });
    }
    return scanWith(parseSafety, file, ctx, progress);
  }

  root.FleetOcr = { parse: parse, scan: scan, parseSafety: parseSafety, scanSafety: scanSafety, pdfText: pdfText, pdfTextFromBytes: pdfTextFromBytes, parseDate: parseDate, nearest: nearest, lsdsIn: lsdsIn, _prepare: prepare };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.FleetOcr;
})(typeof window !== 'undefined' ? window : globalThis);
