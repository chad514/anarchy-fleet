/* Fleet Manager — WorkHub wallet cards. Drivers sign the left (worker) line
   themselves; the employer representative has already signed the right line.
   Stamping is client-side with pdf-lib and queued offline like other files. */
(function () {
  'use strict';
  var PAGE_H = 792, END_INSET = 5, LINE_GAP = 0.4;
  // Shared by all 50 WorkHub cards (verified). PyMuPDF y-down; smaller y is
  // the left/worker line after a 90° CCW read-rotation.
  var WORKER_LINE = { x0: 248, y0: 137, x1: 249, y1: 209 };
  var EMPLOYER_LINE = { x0: 248, y0: 217, x1: 249, y1: 289 };
  // Front-panel preview: the card front is clipped from the letter page and
  // rotated 90° CCW so it reads upright. These are the clip bounds in page
  // points (PyMuPDF y-down) used when the previews were made.
  var FRONT_CLIP = { x0: 216, y0: 43, x1: 398, y1: 304 };
  var TITLE_ALIASES = {
    'Alberta Hours of Service': 'Hours of Service (HOS)',
    'Hours of Service': 'Hours of Service (HOS)',
    'HOS': 'Hours of Service (HOS)',
    'Commercial Vehicles': 'Commercial Vehicles (Load Securement / Weights & Dimensions)',
    'Commercial Vehicle': 'Commercial Vehicles (Load Securement / Weights & Dimensions)'
  };

  window.FleetWallet = function (C) {
    var esc = C.esc, pages = C.pages, forms = C.forms, acts = C.acts;
    var UUIDRE = '([0-9a-fA-F-]{36})';
    function S() { return C.S; }
    function me() { return C.user; }
    function admin() { return C.isAdmin(); }
    function adminView() { return C.adminView ? C.adminView() : admin(); }
    function list() { return S().list('wallet_cards'); }
    function get(id) { return S().get('wallet_cards', id); }
    function name(id) { return C.driverName(id) || '—'; }
    function back(href, text) { return '<p class="no-print"><a href="' + href + '">← ' + esc(text) + '</a></p>'; }
    function ic(n, cls) { return C.icon ? C.icon(n, cls) : ''; }
    function mine(wid) { return list().filter(function (c) { return c.worker_id === (wid || me().id); }); }
    function awaiting(wid) { return mine(wid).filter(function (c) { return !isSigned(c); }); }
    function awaitingCount(wid) { autoCheck(); return awaiting(wid).length; }

    // ---- is a "fully signed" card really signed? ----
    // A card only counts as signed when its status says so AND its signed PDF is on file. If the PDF is
    // missing from storage (checked online, once per card per visit) the card is treated as unsigned so the
    // driver can sign it again. Nothing is deleted. Unknown (offline, no answer) = trust the status.
    var CHECK = {};   // card id -> { path, signedOk, picOk }
    var REBUILD = {}; // card id -> true while its signed picture is being rebuilt
    var autoDone = false;
    function baseName(p) { return String(p || '').split('/').pop(); }
    function isSigned(card) {
      if (!card || card.status !== 'fully_signed' || !card.signed_file_path) return false;
      var k = CHECK[card.id];
      return !(k && k.path === card.signed_file_path && k.signedOk === false);
    }
    // the signed picture sits beside its signed PDF: <id>-signed.pdf -> <id>-front-signed.png (a re-sign uses <id>-signed-<tag>.pdf -> <id>-front-signed-<tag>.png)
    function signedPicFor(card, signedPath) {
      // -line is the preview with the worker signature fitted just above the left line.
      // Older -front-signed.png, -front-signed-fit.png, and -front-signed-box.png files
      // are rebuilt on first open (same as the Dec 6 redraw) so nobody has to sign again.
      var m = /-signed(-[a-z0-9]+)?\.pdf$/.exec(signedPath || '');
      if (m) return signedPath.replace(/-signed(-[a-z0-9]+)?\.pdf$/, '-front-signed-line' + (m[1] || '') + '.png');
      return 'wallet-cards/' + card.worker_id + '/' + card.id + '-front-signed-line.png';
    }
    function signedPathFor(card) {
      var dir = 'wallet-cards/' + card.worker_id + '/', plain = dir + card.id + '-signed.pdf', st = S(), FS = window.FleetSync;
      var unique = dir + card.id + '-signed-' + Date.now().toString(36) + '.pdf';
      if (card.signed_file_path || card.status === 'fully_signed' || CHECK[card.id] || st.files[plain]) return Promise.resolve(unique);
      if (!st.client || !FS || !(C.online ? C.online() : true)) return Promise.resolve(unique);   // cannot tell: a unique name is always safe
      return st.client.storage.from(FS.SAFETY_BUCKET).list('wallet-cards/' + card.worker_id, { limit: 1000 }).then(function (r) {
        if (r.error || !r.data) return unique;
        return r.data.some(function (o) { return o.name === baseName(plain); }) ? unique : plain;
      }, function () { return unique; });
    }
    function checkCards(cards) {
      var st = S(), FS = window.FleetSync;
      if (!st || !st.client || !FS || !(C.online ? C.online() : true)) return Promise.resolve(false);
      var by = {};
      (cards || []).forEach(function (c) {
        if (c.status !== 'fully_signed' || !c.signed_file_path) return;
        var k = CHECK[c.id];
        if (k && k.path === c.signed_file_path) return;
        (by[c.worker_id] = by[c.worker_id] || []).push(c);
      });
      return Promise.all(Object.keys(by).map(function (wid) {
        return st.client.storage.from(FS.SAFETY_BUCKET).list('wallet-cards/' + wid, { limit: 1000 }).then(function (r) {
          if (r.error || !r.data || !r.data.length) return false;   // no answer: leave the status alone
          var names = {}; r.data.forEach(function (o) { names[o.name] = 1; });
          var changed = false;
          by[wid].forEach(function (c) {
            // the folder listing must be believable: the employer PDF has to be in it
            if (c.employer_file_path && !names[baseName(c.employer_file_path)]) return;
            var pic = signedPicFor(c, c.signed_file_path);
            var ok = !!names[baseName(c.signed_file_path)] || !!st.files[c.signed_file_path];
            CHECK[c.id] = { path: c.signed_file_path, signedOk: ok, picOk: !!names[baseName(pic)] || !!st.files[pic] };
            if (!ok) changed = true;
          });
          return changed;
        }, function () { return false; });
      })).then(function (r) { return r.some(Boolean); });
    }
    function autoCheck() {
      if (autoDone || !C.S || !C.user) return;
      var all = admin() ? list() : mine();
      if (!all.length) return;
      autoDone = true;
      setTimeout(function () { checkCards(all).then(function (changed) { if (changed && C.refresh) C.refresh(); }); }, 1500);
    }
    function fmtDay(d) {
      if (!d) return '—';
      return C.fmtDay ? C.fmtDay(d) : String(d).slice(0, 10);
    }
    function fmtDT(iso) {
      if (!iso) return '—';
      try {
        return new Date(iso).toLocaleString('en-CA', { timeZone: 'America/Edmonton', year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' }) + ' (America/Edmonton)';
      } catch (e) { return (C.fmtDT(iso) || String(iso)) + ' (America/Edmonton)'; }
    }

    function nowParts() {
      var d = new Date();
      return { iso: d.toISOString(), label: fmtDT(d.toISOString()), date: d };
    }

    var PAD = { strokes: [], current: null, signed: false };

    function initPad(canvas) {
      PAD = { strokes: [], current: null, signed: false };
      var ctx = canvas.getContext('2d'), drawing = false, last = null;
      var r = window.devicePixelRatio || 1;
      var resize = function () {
        var w = Math.min(560, (canvas.parentNode.clientWidth || 300) - 4);
        canvas.style.width = w + 'px'; canvas.style.height = '160px';
        canvas.width = w * r; canvas.height = 160 * r;
        ctx.setTransform(r, 0, 0, r, 0, 0);
        redraw(canvas);
      };
      var pos = function (e) { var b = canvas.getBoundingClientRect(); return { x: e.clientX - b.left, y: e.clientY - b.top }; };
      canvas.addEventListener('pointerdown', function (e) {
        drawing = true; last = pos(e); PAD.current = [last];
        try { canvas.setPointerCapture(e.pointerId); } catch (x) { }
        e.preventDefault();
      });
      canvas.addEventListener('pointermove', function (e) {
        if (!drawing) return;
        var p = pos(e);
        ctx.beginPath(); ctx.moveTo(last.x, last.y); ctx.lineTo(p.x, p.y); ctx.stroke();
        last = p; PAD.current.push(p); PAD.signed = true; C.setDirty && C.setDirty(true);
        e.preventDefault();
      });
      ['pointerup', 'pointercancel', 'pointerleave'].forEach(function (ev) {
        canvas.addEventListener(ev, function () {
          if (drawing && PAD.current && PAD.current.length > 1) PAD.strokes.push(PAD.current);
          drawing = false; PAD.current = null;
        });
      });
      resize();
    }
    function redraw(canvas) {
      var ctx = canvas.getContext('2d');
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.lineWidth = 2.4; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#111';
      PAD.strokes.forEach(function (s) {
        if (!s.length) return;
        ctx.beginPath(); ctx.moveTo(s[0].x, s[0].y);
        for (var i = 1; i < s.length; i++) ctx.lineTo(s[i].x, s[i].y);
        ctx.stroke();
      });
    }
    function clearPad(canvas) { PAD.strokes = []; PAD.signed = false; redraw(canvas); }
    function undoPad(canvas) { PAD.strokes.pop(); PAD.signed = PAD.strokes.length > 0; redraw(canvas); }

    // Signature sits in a short box just above the left line. The printed name ends
    // near y=231 and the line is near y=372 on the 653×455 front; the box is the
    // lower part of that gap so a tall stroke cannot reach the name.
    var SIG_MAX_H_FRAC = 0.11;
    function fitInBox(imgW, imgH, maxW, maxH) {
      var scale = Math.min(maxW / Math.max(1, imgW), maxH / Math.max(1, imgH));
      return { w: imgW * scale, h: imgH * scale };
    }
    function workerPlacement(imgW, imgH, pageH) {
      var along = (WORKER_LINE.y1 - WORKER_LINE.y0) - 2 * END_INSET;
      // Max height is the short box just above the line, in PDF points (preview px / ~2.5).
      var maxAcross = Math.min(along * 0.35, 20);
      var fit = fitInBox(imgW, imgH, along, maxAcross);
      var offset = (along - fit.w) / 2;
      // rotate -90: width runs down the line, height runs across it. Shift y so the
      // fitted stroke stays centred on the left line, bottom on the line.
      return {
        x: Math.max(WORKER_LINE.x0, WORKER_LINE.x1) + LINE_GAP,
        y: pageH - (WORKER_LINE.y0 + END_INSET) - offset,
        width: fit.w,
        height: fit.h,
        rotate: -90
      };
    }
    function hex(buf) {
      return Array.from(new Uint8Array(buf)).map(function (b) { return b.toString(16).padStart(2, '0'); }).join('');
    }
    async function stampWorkerLine(pdfBytes, pngBytes) {
      var lib = window.PDFLib;
      if (!lib) throw new Error('pdf-lib failed to load');
      pngBytes = await cropInkBytes(pngBytes);
      var pdf = await lib.PDFDocument.load(pdfBytes);
      var page = pdf.getPages()[0];
      var png = await lib.PDFDocument.prototype.embedPng
        ? await pdf.embedPng(pngBytes)
        : await pdf.embedPng(pngBytes);
      var place = workerPlacement(png.width, png.height, page.getSize().height);
      page.drawImage(png, {
        x: place.x, y: place.y, width: place.width, height: place.height,
        rotate: lib.degrees(place.rotate)
      });
      var out = await pdf.save();
      var hash = hex(await crypto.subtle.digest('SHA-256', out));
      return { bytes: out, hash: hash };
    }
    function padPngBytes(canvas) {
      return new Promise(function (res, rej) {
        canvas.toBlob(function (b) {
          if (!b) return rej(new Error('empty signature'));
          b.arrayBuffer().then(function (ab) { res(new Uint8Array(ab)); });
        }, 'image/png');
      });
    }
    async function readFileBytes(path) {
      var f = await S().getFile(path);
      if (f && f.data) return new Uint8Array(f.data);
      var url = await S().fileUrl(path);
      if (!url) throw new Error('Could not load the wallet card PDF (try Sync now).');
      var ab = await (await fetch(url)).arrayBuffer();
      return new Uint8Array(ab);
    }

    function signedPreviewPath(card) { return signedPicFor(card, card.signed_file_path); }
    function displayPreviewPath(card) {
      if (isSigned(card)) return signedPreviewPath(card);
      return card.preview_path || '';
    }
    function fileNameSafe(s) {
      return String(s || 'card').replace(/[^\w]+/g, '_').replace(/^_+|_+$/g, '').replace(/_+/g, '_').slice(0, 60) || 'card';
    }
    function saveFileName(card) {
      return 'WalletCard_' + fileNameSafe(name(card.worker_id)) + '_' + fileNameSafe(card.title || card.id) + '.png';
    }
    function bytesToImage(bytes) {
      return new Promise(function (res, rej) {
        var url = URL.createObjectURL(new Blob([bytes]));
        var img = new Image();
        img.onload = function () { URL.revokeObjectURL(url); res(img); };
        img.onerror = function () { URL.revokeObjectURL(url); rej(new Error('Could not load the card picture.')); };
        img.src = url;
      });
    }
    function closeRatio(ar, target) {
      return Math.abs(ar - target) < 0.08;
    }
    function frontClipSize() { return { w: FRONT_CLIP.x1 - FRONT_CLIP.x0, h: FRONT_CLIP.y1 - FRONT_CLIP.y0 }; }
    function isFrontPreview(imgW, imgH) {
      var cs = frontClipSize();
      return closeRatio(imgW / imgH, cs.h / cs.w);
    }
    // Tight crop to the stroke bounds (plus a 2 px pad). Transparent and near-white
    // pixels are empty, so a white pad background does not count as ink.
    function isInkPixel(data, i) {
      var a = data[i + 3];
      if (a <= 16) return false;
      if (data[i] > 245 && data[i + 1] > 245 && data[i + 2] > 245) return false;
      return true;
    }
    function cropInk(img) {
      var w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
      var src = document.createElement('canvas'); src.width = w; src.height = h;
      var ctx = src.getContext('2d'); ctx.drawImage(img, 0, 0);
      var data = ctx.getImageData(0, 0, w, h).data;
      var minX = w, minY = h, maxX = 0, maxY = 0, found = false;
      for (var y = 0; y < h; y++) {
        for (var x = 0; x < w; x++) {
          if (isInkPixel(data, (y * w + x) * 4)) {
            found = true;
            if (x < minX) minX = x; if (y < minY) minY = y;
            if (x > maxX) maxX = x; if (y > maxY) maxY = y;
          }
        }
      }
      if (!found) return src;
      var pad = 2;
      minX = Math.max(0, minX - pad); minY = Math.max(0, minY - pad);
      maxX = Math.min(w - 1, maxX + pad); maxY = Math.min(h - 1, maxY + pad);
      var cw = maxX - minX + 1, ch = maxY - minY + 1;
      var out = document.createElement('canvas'); out.width = cw; out.height = ch;
      out.getContext('2d').drawImage(src, minX, minY, cw, ch, 0, 0, cw, ch);
      return out;
    }
    function cropInkBytes(pngBytes) {
      return bytesToImage(pngBytes).then(function (img) { return padPngBytes(cropInk(img)); });
    }
    // Map the worker line from the letter-page PDF onto the upright cropped preview.
    // Fit the cropped stroke inside a box just above the left line: keep aspect ratio,
    // centre on the line, bottom on the line, never into the printed name or the right signature.
    function workerBoxOnPreview(W, H) {
      var cs = frontClipSize(), sx = W / cs.h, sy = H / cs.w;
      var x0 = (WORKER_LINE.y0 - FRONT_CLIP.y0) * sx + END_INSET * sx;
      var x1 = (WORKER_LINE.y1 - FRONT_CLIP.y0) * sx - END_INSET * sx;
      var emp0 = (EMPLOYER_LINE.y0 - FRONT_CLIP.y0) * sx;
      var maxW = x1 - x0;
      if (x0 + maxW > emp0 - LINE_GAP * sx) maxW = Math.max(8, emp0 - LINE_GAP * sx - x0);
      var yLine = (cs.w - (Math.max(WORKER_LINE.x0, WORKER_LINE.x1) - FRONT_CLIP.x0)) * sy - LINE_GAP * sy;
      // Keep the top of the box well below the printed name (name ends ~0.51 of height).
      var maxH = Math.min(H * SIG_MAX_H_FRAC, Math.max(12, yLine - H * 0.62));
      return { x0: x0, maxW: maxW, yLine: yLine, maxH: maxH, emp0: emp0 };
    }
    function stampFrontPreview(ctx, sig, W, H) {
      var box = workerBoxOnPreview(W, H);
      var sw = sig.naturalWidth || sig.width, sh = sig.naturalHeight || sig.height;
      var fit = fitInBox(sw, sh, box.maxW, box.maxH);
      var x = box.x0 + (box.maxW - fit.w) / 2;
      var y = box.yLine - fit.h;
      if (x + fit.w > box.emp0 - 4) x = Math.max(box.x0, box.emp0 - 4 - fit.w);
      if (y < 4) y = 4;
      ctx.drawImage(sig, x, y, fit.w, fit.h);
    }
    function stampPdfSpace(ctx, sig, scaleX, scaleY) {
      var place = workerPlacement(sig.naturalWidth || sig.width, sig.naturalHeight || sig.height, PAGE_H);
      ctx.save();
      ctx.translate(0, PAGE_H * scaleY);
      ctx.scale(scaleX, -scaleY);
      ctx.translate(place.x, place.y);
      ctx.rotate(-Math.PI / 2);
      ctx.drawImage(sig, 0, 0, place.width, place.height);
      ctx.restore();
    }
    function drawSigBottomRight(ctx, sig, who, dateStr, W, H) {
      var maxW = Math.min(W * 0.42, 420);
      var scale = maxW / Math.max(1, sig.naturalWidth || sig.width);
      var sw = (sig.naturalWidth || sig.width) * scale;
      var sh = (sig.naturalHeight || sig.height) * scale;
      var pad = Math.max(12, Math.round(W * 0.03));
      var fontPx = Math.max(14, Math.round(W * 0.022));
      var textH = fontPx * 2.6;
      var x = W - pad - sw;
      var y = H - pad - textH - sh;
      if (y < pad) {
        var shrink = (H - pad - textH - pad) / Math.max(1, sh);
        if (shrink < 1) { sw *= shrink; sh *= shrink; }
        x = W - pad - sw;
        y = H - pad - textH - sh;
      }
      ctx.drawImage(sig, x, y, sw, sh);
      ctx.fillStyle = '#111';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'top';
      ctx.font = '500 ' + fontPx + 'px system-ui, sans-serif';
      ctx.fillText(who, W - pad, y + sh + fontPx * 0.2);
      ctx.font = '400 ' + Math.round(fontPx * 0.9) + 'px system-ui, sans-serif';
      ctx.fillText(dateStr, W - pad, y + sh + fontPx * 1.35);
    }
    async function compositeSignatureOnPreview(previewBytes, sigBytes, who, dateStr) {
      var img = await bytesToImage(previewBytes);
      var sig = cropInk(await bytesToImage(sigBytes));
      var canvas = document.createElement('canvas');
      var W = img.naturalWidth || img.width, H = img.naturalHeight || img.height;
      canvas.width = W;
      canvas.height = H;
      var ctx = canvas.getContext('2d');
      var ar = W / H;
      var LETTER = 612 / 792, LETTER_ROT = 792 / 612;
      if (isFrontPreview(W, H)) {
        // WorkHub front-panel preview (cropped, rotated). Place the worker
        // signature on the left line; the employer signature is already on the right.
        ctx.drawImage(img, 0, 0, W, H);
        stampFrontPreview(ctx, sig, W, H);
      } else if (closeRatio(ar, LETTER)) {
        ctx.drawImage(img, 0, 0, W, H);
        stampPdfSpace(ctx, sig, W / 612, H / PAGE_H);
      } else if (closeRatio(ar, LETTER_ROT)) {
        // Readable landscape is a 90° CCW rotation of the letter page.
        // Rotate back to portrait, stamp in PDF space, rotate forward.
        var port = document.createElement('canvas');
        port.width = H;
        port.height = W;
        var pctx = port.getContext('2d');
        pctx.translate(0, W);
        pctx.rotate(-Math.PI / 2);
        pctx.drawImage(img, 0, 0, W, H);
        stampPdfSpace(pctx, sig, H / 612, W / PAGE_H);
        ctx.translate(W, 0);
        ctx.rotate(Math.PI / 2);
        ctx.drawImage(port, 0, 0);
      } else {
        ctx.drawImage(img, 0, 0, W, H);
        drawSigBottomRight(ctx, sig, who, dateStr, W, H);
      }
      return new Promise(function (res, rej) {
        canvas.toBlob(function (b) {
          if (!b) return rej(new Error('Could not save the signed picture.'));
          res(b);
        }, 'image/png');
      });
    }
    function stampPreviewBestEffort(card, sigBytes, when, toPath) {
      if (!card.preview_path) return Promise.resolve(false);
      var who = name(card.worker_id);
      if (who === '—') who = 'Signed';
      var dateStr = fmtDay(when && when.iso);
      return readFileBytes(card.preview_path).then(function (previewBytes) {
        return compositeSignatureOnPreview(previewBytes, sigBytes, who, dateStr);
      }).then(function (blob) {
        return S().putFile(toPath || signedPreviewPath(card), blob).then(function () { return true; });
      }).catch(function (e) {
        console.warn('wallet card signed preview', e);
        return false;
      });
    }
    // Pull the drawn signature back out of an already-signed PDF (it is the last picture added to page 1).
    async function signatureFromSignedPdf(pdfBytes) {
      var lib = window.PDFLib;
      if (!lib) throw new Error('pdf-lib failed to load');
      var pdf = await lib.PDFDocument.load(pdfBytes);
      var res = pdf.getPages()[0].node.Resources();
      var xo = res && res.lookupMaybe(lib.PDFName.of('XObject'), lib.PDFDict);
      var best = null;
      if (xo) xo.entries().forEach(function (e) { if (e[1] instanceof lib.PDFRef && (!best || e[1].objectNumber > best.objectNumber)) best = e[1]; });
      var st = best && pdf.context.lookup(best);
      if (!st || !st.dict || !/Image/.test(String(st.dict.get(lib.PDFName.of('Subtype'))))) throw new Error('no signature picture in the signed PDF');
      var w = st.dict.get(lib.PDFName.of('Width')).asNumber(), h = st.dict.get(lib.PDFName.of('Height')).asNumber();
      if (!/DeviceRGB/.test(String(st.dict.get(lib.PDFName.of('ColorSpace')))) || st.dict.get(lib.PDFName.of('BitsPerComponent')).asNumber() !== 8) throw new Error('unsupported signature picture');
      var rgb = lib.decodePDFRawStream(st).decode(), alpha = null;
      var smRef = st.dict.get(lib.PDFName.of('SMask'));
      if (smRef) alpha = lib.decodePDFRawStream(pdf.context.lookup(smRef)).decode();
      if (rgb.length < w * h * 3) throw new Error('unreadable signature picture');
      var cv = document.createElement('canvas'); cv.width = w; cv.height = h;
      var cx = cv.getContext('2d'), id = cx.createImageData(w, h);
      for (var i = 0, n = w * h; i < n; i++) {
        id.data[i * 4] = rgb[i * 3]; id.data[i * 4 + 1] = rgb[i * 3 + 1]; id.data[i * 4 + 2] = rgb[i * 3 + 2];
        id.data[i * 4 + 3] = alpha ? alpha[i] : 255;
      }
      cx.putImageData(id, 0, 0);
      return padPngBytes(cv);
    }
    // A card signed before the signed picture existed (or whose picture upload never finished): rebuild the picture
    // from the signed PDF's own signature. Adds a file; never changes the signed PDF or the card row.
    function rebuildSignedPicture(card) {
      if (!card || !card.signed_file_path || !card.preview_path || REBUILD[card.id]) return Promise.resolve(false);
      REBUILD[card.id] = true;
      return readFileBytes(card.signed_file_path).then(signatureFromSignedPdf).then(function (sig) {
        return stampPreviewBestEffort(card, sig, { iso: card.driver_signed_at }, signedPreviewPath(card));
      }).then(function (r) { return !!r; }, function (e) {
        console.warn('wallet card picture rebuild', e); return false;
      }).then(function (okRes) { delete REBUILD[card.id]; return okRes; });
    }
    function downloadBlob(blob, fname) {
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = fname;
      a.rel = 'noopener';
      document.body.appendChild(a);
      a.click();
      setTimeout(function () { try { URL.revokeObjectURL(a.href); } catch (e) {} a.remove(); }, 1500);
    }
    function previewHtml(card) {
      var signedSrc = isSigned(card) ? signedPreviewPath(card) : '';
      var orig = card.preview_path || '';
      var src = signedSrc || orig;
      var fallback = (signedSrc && orig && signedSrc !== orig) ? orig : '';
      return '<figure class="wc-preview-wrap" id="wc-preview-fig">' +
        (src ? '<img id="wc-preview" alt="Wallet card front" data-src="' + esc(src) + '"' +
          (fallback ? ' data-fallback="' + esc(fallback) + '"' : '') + '>'
          : '<div class="muted" style="padding:1rem">No preview image on file. Open the PDF after you sign.</div>') +
        '</figure>' +
        '<div class="wc-preview-legend"><span>Left line: ' + (isSigned(card) ? '<i class="k-worker">signed by ' + esc(name(card.worker_id)) + '</i>' : '<i class="k-worker">you sign here</i> (labelled with your name)') + '</span>' +
        '<span>Right line: <i class="k-employer">employer representative' + (card.employer_signed_by ? ' · ' + esc(name(card.employer_signed_by)) : '') + '</i></span></div>' +
        (src ? '<div class="actions" id="wc-save-wrap"><button type="button" class="btn sec" id="wc-save-device" data-act="wc-save-device" data-id="' + esc(card.id) + '">Save to device</button></div>' : '');
    }
    function hydratePreviews() {
      Array.prototype.forEach.call(document.querySelectorAll('img[data-src]'), function (img) {
        S().fileUrl(img.getAttribute('data-src')).then(function (url) {
          if (url) { img.src = url; return; }
          var fb = img.getAttribute('data-fallback');
          if (!fb) return;
          return S().fileUrl(fb).then(function (u) { if (u) img.src = u; });
        });
      });
    }

    function metaBits(c) {
      var bits = [];
      if (c.certificate_number) bits.push('Cert. #' + esc(c.certificate_number));
      if (c.issued_on) bits.push('Issued ' + esc(fmtDay(c.issued_on)));
      if (c.expires_on) bits.push('Expires ' + esc(fmtDay(c.expires_on)));
      return bits.join(' · ');
    }
    function listPage() {
      var A = adminView(), cards = A ? list() : mine();
      if (A) return C.go('#/wallet-cards/admin');
      var wait = cards.filter(function (c) { return !isSigned(c); });
      var done = cards.filter(function (c) { return isSigned(c); });
      var row = function (c) {
        var waiting = !isSigned(c);
        var thumb = displayPreviewPath(c) || c.preview_path;
        var thumbHtml = thumb ? '<img class="wc-thumb" data-src="' + esc(thumb) + '"' +
          (c.preview_path && thumb !== c.preview_path ? ' data-fallback="' + esc(c.preview_path) + '"' : '') +
          ' alt="">' : '<span class="wc-thumb"></span>';
        return '<a class="card wc-row' + (waiting ? '' : ' done') + '" href="#/wallet-cards/' + c.id + '" id="card-' + c.id + '">' +
          thumbHtml +
          '<div class="bd-main"><div class="bd-title">' + esc(c.title) + '</div>' +
          '<div class="bd-meta muted">' + metaBits(c) + '</div>' +
          '<div class="wc-status"><span class="badge ' + (waiting ? 'b-wait' : 'b-full') + '">' + (waiting ? 'Awaiting your signature' : 'Fully signed') + '</span>' +
            (C.pending('wallet_cards', c.id) || '') + '</div></div></a>';
      };
      C.layout('Sign my wallet cards',
        '<div class="page-head"><div><div class="eyebrow">Driver portal · ' + esc(me().name) + '</div>' +
        '<h1>Sign my wallet cards</h1></div></div>' +
        '<p class="wc-intro">The employer representative has already signed the <b>right-hand</b> line. To be DOT compliant, you still need to sign the <b>left-hand</b> line (the one labelled with your name) yourself.</p>' +
        (wait.length ? '<h2>Awaiting your signature <span class="nav-n">' + wait.length + '</span></h2><div class="wc-list" id="wc-waiting">' + wait.map(row).join('') + '</div>' : '<div class="flash ok" id="wc-caught-up">You’re caught up — every card is fully signed.</div>') +
        (done.length ? '<h2>Fully signed</h2><div class="wc-list" id="wc-done">' + done.map(row).join('') + '</div>' : ''));
      hydratePreviews();
      // check the signed files once, then rebuild any missing signed pictures from the signed PDFs
      var shown = list().filter(function (c) { return c.worker_id === me().id; });
      checkCards(shown).then(function (changed) {
        if (changed) return C.refresh && C.refresh();
        var todo = shown.filter(function (c) { var k = CHECK[c.id]; return isSigned(c) && k && k.picOk === false; });
        return todo.reduce(function (p, c) { return p.then(function () { return rebuildSignedPicture(c); }); }, Promise.resolve()).then(function () {
          if (todo.length && document.getElementById('wc-done')) hydratePreviews();
        });
      });
    }

    function auditHtml(card) {
      return '<div class="card wc-audit" id="wc-audit"><h2 style="margin-top:0">Audit trail</h2><dl class="kv">' +
        '<dt>Status</dt><dd>' + (isSigned(card) ? '<span class="badge b-full">Fully signed</span>' : '<span class="badge b-wait">Awaiting driver</span>') + '</dd>' +
        '<dt>Employer signer</dt><dd>' + esc(name(card.employer_signed_by)) + (card.employer_signed_by ? ' <code>' + esc(card.employer_signed_by) + '</code>' : '') + '</dd>' +
        '<dt>Employer signed at</dt><dd>' + esc(fmtDT(card.employer_signed_at)) + '</dd>' +
        '<dt>Driver signer</dt><dd>' + (card.driver_signed_by ? esc(name(card.driver_signed_by)) + ' <code>' + esc(card.driver_signed_by) + '</code>' : '—') + '</dd>' +
        '<dt>Driver signed at</dt><dd>' + esc(fmtDT(card.driver_signed_at)) + '</dd>' +
        '<dt>Attestation</dt><dd>' + (card.driver_attested ? 'Yes — “I confirm this is my signature”' : '—') + '</dd>' +
        '<dt>SHA-256</dt><dd>' + (card.sha256 ? '<code id="wc-hash">' + esc(card.sha256) + '</code>' : '—') + '</dd>' +
        '<dt>Attached to</dt><dd>' + attachLabel(card) + '</dd>' +
        '</dl></div>';
    }
    function attachLabel(card) {
      if (card.ticket_id) {
        var t = S().get('tickets', card.ticket_id);
        return 'Ticket' + (t ? ' · ' + esc(t.ticket_type || t.title || card.title) : '') + ' <code>' + esc(card.ticket_id) + '</code>';
      }
      if (card.training_record_id) {
        var r = S().get('training_records', card.training_record_id);
        return 'Training record' + (r ? ' · ' + esc(r.title) : '') + ' <code>' + esc(card.training_record_id) + '</code>';
      }
      return '—';
    }

    function signPage(id) {
      var card = get(id);
      if (!card) return C.go('#/wallet-cards');
      if (!admin() && card.worker_id !== me().id) return C.denied();
      var done = isSigned(card);
      var lost = card.status === 'fully_signed' && !done;   // says signed, but the signed PDF is not on file
      var when = nowParts();
      var body = back(adminView() ? '#/wallet-cards/admin' : '#/wallet-cards', 'Wallet cards') +
        '<div class="page-head"><div><div class="eyebrow">' + esc(name(card.worker_id)) + ' · WorkHub wallet card</div>' +
        '<h1>' + esc(card.title) + '</h1></div></div>' +
        '<div class="muted wc-card-meta">' + metaBits(card) + '</div>' +
        previewHtml(card);
      if (done) {
        body += '<div class="card signed-box" id="signed-box">✅ Fully signed ' + esc(fmtDT(card.driver_signed_at)) + '.' +
          '<div class="actions"><a class="btn sm sec" id="wc-open-pdf" data-file-link="' + esc(card.signed_file_path) + '">📄 Open signed PDF</a>' +
          (admin() ? ' <button type="button" class="btn sm sec" id="wc-reset" data-act="wc-reset" data-id="' + esc(card.id) + '">Reset so the driver can sign again</button>' : '') + '</div></div>' + auditHtml(card);
      } else if (adminView() && card.worker_id !== me().id) {
        body += '<div class="flash warn" id="wc-admin-wait">' + (lost ? 'The signed copy of this card is not on file. ' : '') + 'Awaiting this driver’s own signature. You cannot sign the worker line for them.</div>' + auditHtml(card);
      } else {
        body += (lost ? '<div class="flash warn" id="wc-lost">The saved signed copy of this card could not be found, so it needs your signature again. Your earlier signing is kept in the audit trail.</div>' : '') + '<form class="card sign-card" id="sign-form" data-form="wc-sign" data-id="' + card.id + '">' +
          '<h2 style="margin-top:0">Sign the left line</h2>' +
          '<p class="muted">Sign with your finger or mouse. This is saved onto the wallet card (the line labelled with your name). The employer has already signed the right side.</p>' +
          '<div class="sig-label">Your signature</div>' +
          '<div class="sig-wrap"><canvas id="sig-wallet" class="sf-sig" height="160"></canvas>' +
          '<div class="sig-toolbar"><button type="button" class="btn sm sec" id="sig-clear" data-act="wc-sig-clear">Clear</button>' +
          '<button type="button" class="btn sm sec" id="sig-undo" data-act="wc-sig-undo">Undo</button></div></div>' +
          '<div class="muted">Sign with your finger (or mouse) above.</div>' +
          '<div class="wc-attest">' +
            '<label class="check"><input type="checkbox" id="sig-attest" name="attest"> I confirm this is my signature</label>' +
            '<div class="wc-when">Date and time of signing: <b id="sig-when">' + esc(when.label) + '</b></div>' +
          '</div>' +
          '<div class="actions"><button type="submit" class="btn big" id="sig-save">Sign &amp; save</button></div>' +
          '<p class="muted">Works offline — the signed PDF uploads when you have service.</p>' +
          '</form><p id="sig-err" class="flash err" hidden></p>';
      }
      C.layout(card.title, body);
      hydratePreviews();
      try { window.scrollTo(0, 0); } catch (e) { }
      // confirm the signed files are on file once; rebuild a missing signed picture from the signed PDF
      if (card.status === 'fully_signed') {
        checkCards([card]).then(function (changed) {
          if (changed) return C.refresh && C.refresh();
          if (!isSigned(card)) return;
          return S().fileUrl(signedPreviewPath(card)).then(function (url) {
            if (url) return;
            return rebuildSignedPicture(card).then(function (okRes) {
              if (okRes && document.getElementById('wc-preview')) hydratePreviews();
            });
          });
        });
      }
      if (!done && document.getElementById('sig-wallet')) {
        initPad(document.getElementById('sig-wallet'));
        document.getElementById('sig-clear').onclick = function () { clearPad(document.getElementById('sig-wallet')); };
        document.getElementById('sig-undo').onclick = function () { undoPad(document.getElementById('sig-wallet')); };
        var tick = setInterval(function () {
          var el = document.getElementById('sig-when'); if (!el) { clearInterval(tick); return; }
          el.textContent = nowParts().label;
        }, 1000);
      }
    }

    forms['wc-sign'] = function (f, d) {
      var id = f.getAttribute('data-id'), card = get(id), canvas = document.getElementById('sig-wallet');
      var err = document.getElementById('sig-err');
      if (err) err.hidden = true;
      if (!card) return;
      if (card.worker_id !== me().id) { C.toast('You can only sign your own wallet cards.'); return; }
      if (!PAD.signed) { if (err) { err.hidden = false; err.textContent = 'Please sign on the pad first.'; } return; }
      if (!document.getElementById('sig-attest').checked) { if (err) { err.hidden = false; err.textContent = 'Please confirm this is your signature.'; } return; }
      var btn = document.getElementById('sig-save');
      if (btn) { btn.disabled = true; btn.textContent = 'Signing…'; }
      var when = nowParts();
      padPngBytes(canvas).then(function (pngBytes) {
        return readFileBytes(card.employer_file_path).then(function (pdfBytes) {
          return stampWorkerLine(pdfBytes, pngBytes);
        }).then(function (stamped) {
          // first signing keeps the usual name; signing again (earlier signed file missing, or admin reset) gets its own
          // name so it never collides with an old file that is still in storage
          return signedPathFor(card).then(function (path) {
            var blob = new Blob([stamped.bytes], { type: 'application/pdf' });
            return S().putFile(path, blob).then(function () {
              return stampPreviewBestEffort(card, pngBytes, when, signedPicFor(card, path)).then(function () {
                return { stamped: stamped, path: path };
              });
            });
          });
        });
      }).then(function (r) {
        var row = Object.assign({}, card, {
          status: 'fully_signed',
          driver_signed_by: me().id,
          driver_signed_at: when.iso,
          driver_attested: true,
          signed_file_path: r.path,
          sha256: r.stamped.hash,
          deleted: false
        });
        return S().save('wallet_cards', row, 'update').then(function () {
          C.flash('ok', 'Wallet card signed.' + (C.online && C.online() ? '' : ' It will upload when you have service.'));
          C.go('#/wallet-cards/' + card.id);
        });
      }).catch(function (e) {
        if (err) { err.hidden = false; err.textContent = 'Could not stamp the card: ' + (e && e.message ? e.message : e); }
        if (btn) { btn.disabled = false; btn.textContent = 'Sign & save'; }
      });
    };

    acts['wc-save-device'] = function (el) {
      var id = el && el.getAttribute('data-id'), card = get(id);
      if (!card) return;
      var path = displayPreviewPath(card) || card.preview_path;
      if (!path) { C.toast('No card picture to save.'); return; }
      var loadUrl = S().fileUrl(path).then(function (url) {
        if (url) return url;
        if (card.preview_path && card.preview_path !== path) return S().fileUrl(card.preview_path);
        return null;
      });
      loadUrl.then(function (url) {
        if (!url) throw new Error('Could not load the card picture (try Sync now).');
        return fetch(url).then(function (res) { return res.blob(); });
      }).then(function (blob) {
        var type = blob.type || 'image/png';
        var fname = saveFileName(card);
        if (/jpe?g/i.test(type)) fname = fname.replace(/\.png$/i, '.jpg');
        var file = new File([blob], fname, { type: type });
        if (navigator.canShare && navigator.share) {
          try {
            if (navigator.canShare({ files: [file] })) {
              return navigator.share({ files: [file], title: card.title || 'Wallet card' }).catch(function (e) {
                if (e && e.name === 'AbortError') return;
                downloadBlob(blob, fname);
              });
            }
          } catch (e) { /* canShare may throw when files are unsupported */ }
        }
        downloadBlob(blob, fname);
      }).catch(function (e) {
        C.toast(e && e.message ? e.message : 'Could not save the card picture.');
      });
    };

    // Admin: put a card back to awaiting the driver's signature (fleet_42). The old signed files stay in storage.
    acts['wc-reset'] = function (el) {
      var id = el && el.getAttribute('data-id'), card = get(id);
      if (!card || !admin()) return;
      if (C.needOnline && C.needOnline()) return;
      if (!confirm('Reset this card so ' + name(card.worker_id) + ' can sign it again? The old signed copy is kept on file.')) return;
      S().client.rpc('wallet_card_reset', { p_id: id, p_reason: 'reset by ' + (me().name || 'admin') + ' from the card page' }).then(function (r) {
        if (r.error) throw r.error;
        delete CHECK[id];
        return S().sync({ full: true });
      }).then(function () {
        C.flash('ok', 'Card reset. ' + name(card.worker_id) + ' can sign it again.');
        C.go('#/wallet-cards/' + id);
      }).catch(function (e) {
        C.toast('Could not reset: ' + (e && e.message ? e.message : e));
      });
    };

    function adminPage(q) {
      if (!adminView()) return C.go('#/wallet-cards');
      q = q || {};
      var cards = list().slice();
      var wait = cards.filter(function (c) { return !isSigned(c); });
      var done = cards.filter(function (c) { return isSigned(c); });
      var filter = q.status || 'all';
      checkCards(cards).then(function (changed) { if (changed && C.refresh) C.refresh(); });
      var shown = cards.filter(function (c) {
        if (filter === 'awaiting_driver' && isSigned(c)) return false;
        if (filter === 'fully_signed' && !isSigned(c)) return false;
        return true;
      }).sort(function (a, b) {
        var ad = isSigned(a) ? 0 : 1, bd = isSigned(b) ? 0 : 1;
        if (ad !== bd) return ad - bd;
        return (name(a.worker_id) + a.title).localeCompare(name(b.worker_id) + b.title);
      });
      var chip = function (id, label) {
        return '<a class="chip' + (filter === id ? ' on' : '') + '" href="#/wallet-cards/admin' + (id === 'all' ? '' : '?status=' + id) + '">' + label + '</a>';
      };
      var rows = shown.map(function (c) {
        var full = isSigned(c);
        return '<tr class="' + (full ? '' : 'r-expired') + '">' +
          '<td>' + esc(name(c.worker_id)) + '</td>' +
          '<td><a href="#/wallet-cards/' + c.id + '"><b>' + esc(c.title) + '</b></a><div class="muted">' + (c.certificate_number ? '#' + esc(c.certificate_number) : '') + '</div></td>' +
          '<td>' + (full ? '<span class="badge b-full">Fully signed</span>' : '<span class="badge b-wait">Awaiting driver</span>') + '</td>' +
          '<td class="hide-sm">' + esc(name(c.employer_signed_by)) + '<div class="muted">' + esc(fmtDT(c.employer_signed_at)) + '</div></td>' +
          '<td class="hide-sm">' + (full ? esc(name(c.driver_signed_by)) + '<div class="muted">' + esc(fmtDT(c.driver_signed_at)) + '</div>' : '—') + '</td>' +
          '<td class="hide-sm">' + (c.sha256 ? '<code title="' + esc(c.sha256) + '">' + esc(c.sha256.slice(0, 12)) + '…</code>' : '—') + '</td>' +
          '</tr>';
      }).join('');
      C.layout('Wallet card signatures',
        '<div class="page-head"><div><div class="eyebrow">Admin · compliance</div><h1>Wallet card signatures</h1></div></div>' +
        '<p class="wc-intro">Each wallet card must be signed on both lines to be DOT compliant: the employer representative signs the right-hand (unlabelled) line, and the driver signs the left-hand line themselves.</p>' +
        '<div class="wc-stats" id="wc-admin-stats">' +
          '<div class="ms"><b>' + cards.length + '</b>Cards on file</div>' +
          '<div class="ms ms-amber"><b>' + wait.length + '</b>Awaiting driver</div>' +
          '<div class="ms ms-green"><b>' + done.length + '</b>Fully signed</div>' +
        '</div>' +
        '<div class="wc-filter" id="wc-admin-filters">' + chip('all', 'All') + chip('awaiting_driver', 'Awaiting driver') + chip('fully_signed', 'Fully signed') + '</div>' +
        '<div class="card table-wrap" id="wc-admin-table"><table><thead><tr><th>Worker</th><th>Card</th><th>Status</th><th class="hide-sm">Employer</th><th class="hide-sm">Driver</th><th class="hide-sm">SHA-256</th></tr></thead><tbody>' +
          (rows || '<tr><td colspan="6" class="muted">No wallet cards on file.</td></tr>') +
        '</tbody></table></div>');
    }

    function route(p, q) {
      var m;
      if (p === '/wallet-cards/admin') { adminPage(q); return true; }
      if ((m = p.match(new RegExp('^/wallet-cards/' + UUIDRE + '$')))) { signPage(m[1]); return true; }
      if (p === '/wallet-cards') { listPage(); return true; }
      return false;
    }

    // for the ticket / training pages: the signed card picture, or nothing
    function cardsForTicket(ticketId) { return list().filter(function (c) { return c.ticket_id === ticketId && isSigned(c); }); }
    function ticketHtml(ticketId) {
      var cards = cardsForTicket(ticketId);
      if (!cards.length) return '';
      return cards.map(function (c) {
        return '<div class="card wc-ticket-sig" data-wc-card="' + esc(c.id) + '"><b>Signed wallet card</b> <span class="muted">signed by ' + esc(name(c.driver_signed_by)) + ' · ' + esc(fmtDT(c.driver_signed_at)) + '</span>' +
          '<a href="#/wallet-cards/' + esc(c.id) + '"><img class="wc-ticket-img" data-src="' + esc(signedPreviewPath(c)) + '"' + (c.preview_path ? ' data-fallback="' + esc(c.preview_path) + '"' : '') + ' alt="Signed wallet card"></a></div>';
      }).join('');
    }
    window.FleetWalletUI = { isSigned: isSigned, ticketHtml: ticketHtml, hydrate: function () {
      hydratePreviews();
      cardsForTicket && Array.prototype.forEach.call(document.querySelectorAll('[data-wc-card]'), function (el) {
        var c = get(el.getAttribute('data-wc-card'));
        if (!c) return;
        checkCards([c]).then(function () {
          var k = CHECK[c.id];
          if (k && k.signedOk && k.picOk === false) rebuildSignedPicture(c).then(function (okRes) { if (okRes) hydratePreviews(); });
        });
      });
    } };

    return {
      route: route,
      awaitingCount: awaitingCount,
      mine: mine,
      titleAliases: TITLE_ALIASES
    };
  };
})();
