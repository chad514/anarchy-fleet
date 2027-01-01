/* Service worker: keeps the app itself (not your data) on the phone so it opens with no connection.
   Data lives in IndexedDB and is synced by js/sync.js. Bump VERSION when you change app files.
   Updates: the new worker installs in the background and WAITS; the app shows an "Update available" banner and only
   activates it (then reloads) when the user taps it.
   The photo reader (js/vendor/ocr, about 12 MB) is NOT in the shell: it is fetched the first time a ticket photo is read and kept in its own
   cache (fleet-ocr-1), which a version bump does not wipe, so it downloads once and then works with no connection. */
var VERSION = 'fleet-sync-v122', OCR_CACHE = 'fleet-ocr-1';
var SHELL = ['./', './index.html', './css/style.css', './js/config.js', './js/vendor/supabase.js', './js/sync.js', './js/icons.js', './js/safety.js', './js/binder.js', './js/doc-slots.js', './js/rmhistory.js', './js/workorders.js', './js/shopinventory.js', './js/serviceschedules.js', './js/lease.js', './js/ocr.js', './js/timer.js', './js/tickets.js', './js/nordic-export.js', './templates/Nordic_ContractorInvoice_TEMPLATE.xlsx', './js/vendor/pdf-lib.min.js', './js/wallet-cards.js', './js/vendor/xlsx.mini.min.js', './js/app.js',
  './img/logo.jpg', './img/logo-bg.png', './img/logo-bg-dark.png', './img/icon-192.png', './img/icon-512.png', './img/icon-maskable-512.png', './img/apple-touch-icon.png', './manifest.webmanifest'];

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(VERSION).then(function (c) { return c.addAll(SHELL.map(function (u) { return new Request(u, { cache: 'reload' }); })); }));
});
// a new version waits until the user taps "Tap to reload" in the app (never reloads a page that is being filled in)
self.addEventListener('message', function (e) { if (e.data && e.data.type === 'SKIP_WAITING') self.skipWaiting(); });
self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k !== VERSION && k !== OCR_CACHE; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});
self.addEventListener('fetch', function (e) {
  var req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return; // Supabase calls go straight to the network
  if (req.mode === 'navigate') {                                           // opening the app: cached page, refresh in background
    e.respondWith(caches.match('./index.html').then(function (hit) {
      var net = fetch(req).then(function (r) { if (r.ok) caches.open(VERSION).then(function (c) { c.put('./index.html', r.clone()); }); return r; });
      return hit || net;
    }));
    return;
  }
  if (/\/js\/config\.js$/.test(url.pathname)) {                             // config: network first so a new URL/key is picked up
    e.respondWith(fetch(req).then(function (r) { if (r.ok) { var cp = r.clone(); caches.open(VERSION).then(function (c) { c.put(req, cp); }); } return r; })
      .catch(function () { return caches.match(req); }));
    return;
  }
  if (/\/js\/vendor\/ocr\//.test(url.pathname)) {                             // photo reader files: own long-lived cache, cache first
    e.respondWith(caches.open(OCR_CACHE).then(function (c) {
      return c.match(req).then(function (hit) {
        return hit || fetch(req).then(function (r) { if (r.ok) c.put(req, r.clone()); return r; });
      });
    }));
    return;
  }
  e.respondWith(caches.match(req).then(function (hit) {                     // everything else: cache first, update in background
    var net = fetch(req).then(function (r) { if (r.ok) { var cp = r.clone(); caches.open(VERSION).then(function (c) { c.put(req, cp); }); } return r; });
    if (hit) { net.catch(function () { }); return hit; }
    return net;
  }));
});
