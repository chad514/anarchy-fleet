/* Floating elapsed-time timer ("HUD"): a small draggable clock that stays on top of every screen.
   Start it, work, and tap "Use for ticket hours" to fill the ticket's Hours field (nearest half hour:
   under 15 min rounds down, 15–44 min = .5, 45+ rounds up). Runs on timestamps, so it keeps counting while the
   phone is locked or the app is closed. Position, minimized/expanded, shown/hidden and the running time are kept
   per user in localStorage on this device. Nothing is sent to the server. */
(function () {
  'use strict';
  var KEY = 'anarchy-elapsed-hud', hud = null, uid = null, tickT = 0, drag = null, toastFn = null, listeners = [];
  var state = blank();
  function blank() { return { on: false, startTs: null, accumMs: 0, runningSince: null, status: 'idle', minimized: false, side: 'right', y: null }; }
  function pad(n) { return n < 10 ? '0' + n : '' + n; }
  function fmtHMS(ms) { ms = Math.max(0, Math.floor(ms / 1000)); return pad(Math.floor(ms / 3600)) + ':' + pad(Math.floor((ms % 3600) / 60)) + ':' + pad(ms % 60); }
  // nearest 0.5 h: 2h14m -> 2.0, 2h15m -> 2.5, 2h44m -> 2.5, 2h45m -> 3.0
  function hoursVal(ms) { return Math.floor(Math.max(0, ms) / 60000 / 30 + 0.5) / 2; }
  function fmtHours(ms) { return hoursVal(ms).toFixed(1) + ' h'; }
  function timeStr(d) { return pad(d.getHours()) + ':' + pad(d.getMinutes()); }
  function startedBefore(ts) { if (!ts) return false; var a = new Date(ts), n = new Date(); return a.getFullYear() !== n.getFullYear() || a.getMonth() !== n.getMonth() || a.getDate() !== n.getDate(); }
  function parseStart(v) { if (!v) return null; var p = v.split(':'), d = new Date(); d.setHours(+p[0], +p[1] || 0, 0, 0); if (d.getTime() - Date.now() > 2 * 60000) d.setDate(d.getDate() - 1); return d.getTime(); }
  function elapsedNow() { if (state.status === 'idle' || state.startTs == null) return 0; return state.accumMs + (state.status === 'running' && state.runningSince ? Date.now() - state.runningSince : 0); }
  function $(id) { return document.getElementById(id); }
  function toast(m) { if (toastFn) toastFn(m); }
  function key() { return KEY + ':' + uid; }
  function save() { if (!uid) return; try { localStorage.setItem(key(), JSON.stringify(state)); } catch (e) { } }
  function load() {
    state = blank();
    try { var s = JSON.parse(localStorage.getItem(key()) || 'null'); if (s && typeof s === 'object') Object.keys(state).forEach(function (k) { if (s[k] !== undefined) state[k] = s[k]; }); } catch (e) { }
  }
  function changed() { listeners.forEach(function (f) { try { f(); } catch (e) { } }); }

  var HTML = '<div class="hud-head" data-drag><span class="grab" aria-hidden="true"><i></i><i></i><i></i></span><span class="hud-title">Elapsed time</span>' +
    '<span class="mini-dot" aria-hidden="true"></span><span class="elapsed-mini" id="hudMini">00:00:00</span>' +
    '<span class="head-btns"><button type="button" class="icon-btn" id="hudMin" aria-label="Minimize timer" title="Minimize"><svg class="ic" viewBox="0 0 24 24" id="hudMinIcon"><path d="M6 12h12"/></svg></button>' +
    '<button type="button" class="icon-btn hide-btn" id="hudHide" aria-label="Hide timer" title="Hide (keeps counting)"><svg class="ic" viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg></button></span></div>' +
    '<div class="hud-body"><div class="elapsed" id="hudElapsed">00:00:00</div><div class="hours-line" id="hudHours">0.0 h</div>' +
    '<div class="status-row"><span class="live" id="hudLive"><i></i> <span>Not started</span></span><span class="yesterday" id="hudYest" hidden>Started yesterday</span></div>' +
    '<div class="start-row"><label>Start time<input type="time" id="hudStart" step="60" aria-label="Start time"></label><button type="button" class="start-now" id="hudNow">Start now</button></div>' +
    '<div class="hud-actions"><button type="button" class="sec" id="hudPause">Pause</button><button type="button" class="sec" id="hudReset">Reset</button><button type="button" class="sec" id="hudStop">Stop</button></div>' +
    '<button type="button" class="use-btn" id="hudUse">Use for ticket hours</button></div>';

  function build() {
    if (hud) return;
    hud = document.createElement('aside'); hud.id = 'hud'; hud.className = 'is-idle no-print'; hud.setAttribute('aria-label', 'Elapsed time tracker'); hud.setAttribute('role', 'complementary'); hud.hidden = true;
    hud.innerHTML = HTML; document.body.appendChild(hud);
    hud.addEventListener('pointerdown', onDown); hud.addEventListener('pointermove', onMove); hud.addEventListener('pointerup', onUp); hud.addEventListener('pointercancel', onUp);
    $('hudMin').addEventListener('click', function (e) { e.stopPropagation(); toggleMin(); });
    $('hudHide').addEventListener('click', function (e) { e.stopPropagation(); setOn(false); });
    $('hudNow').addEventListener('click', startNow);
    $('hudPause').addEventListener('click', function () { if (state.status === 'running') pause(); else resume(); });
    $('hudReset').addEventListener('click', reset); $('hudStop').addEventListener('click', stop); $('hudUse').addEventListener('click', useHours);
    $('hudStart').addEventListener('change', applyPicked);
    window.addEventListener('resize', function () { layout(false); });
    document.addEventListener('visibilitychange', tick);
    window.addEventListener('storage', function (e) { if (uid && e.key === key()) { load(); chrome(); tick(); layout(false); } });
    setInterval(tick, 250);
  }
  function chrome() {
    if (!hud) return;
    hud.hidden = !(uid && state.on);
    hud.classList.toggle('minimized', !!state.minimized);
    ['idle', 'paused', 'stopped', 'running'].forEach(function (s) { hud.classList.toggle('is-' + s, state.status === s); });
    var mb = $('hudMin'); mb.setAttribute('aria-label', state.minimized ? 'Expand timer' : 'Minimize timer'); mb.title = state.minimized ? 'Expand' : 'Minimize';
    $('hudMinIcon').innerHTML = state.minimized ? '<path d="M8 14l4-4 4 4"/>' : '<path d="M6 12h12"/>';
    $('hudLive').querySelector('span').textContent = { running: 'Running', paused: 'Paused', stopped: 'Stopped' }[state.status] || 'Not started';
    $('hudPause').textContent = state.status === 'running' ? 'Pause' : 'Resume';
    $('hudPause').disabled = state.status === 'idle'; $('hudStop').disabled = state.status === 'idle' || state.status === 'stopped';
    if (state.startTs) $('hudStart').value = timeStr(new Date(state.startTs)); else if (!$('hudStart').value) $('hudStart').value = timeStr(new Date());
    $('hudYest').hidden = !startedBefore(state.startTs);
  }
  function tick() {
    if (!hud || hud.hidden) return;
    var ms = elapsedNow(); $('hudElapsed').textContent = fmtHMS(ms); $('hudMini').textContent = fmtHMS(ms); $('hudHours').textContent = fmtHours(ms);
  }
  function insets() {
    var wide = window.matchMedia('(min-width: 1000px)').matches, tb = document.querySelector('.topbar');
    var top = (tb ? tb.getBoundingClientRect().bottom : 0) + 8, bottom = 8;
    if (!wide) { var tab = document.querySelector('.tabbar'); bottom = (tab ? window.innerHeight - tab.getBoundingClientRect().top : 68) + 8; }
    return { top: Math.max(top, 8), bottom: bottom, left: 8, right: 8 };
  }
  function place(side, y, snap) {
    if (!hud || hud.hidden) return;
    var box = insets(), w = hud.offsetWidth, h = hud.offsetHeight, maxY = Math.max(box.top, window.innerHeight - box.bottom - h);
    if (y == null || isNaN(y)) y = window.innerHeight - box.bottom - h - 12;
    y = Math.min(maxY, Math.max(box.top, y));
    var x = side === 'left' ? box.left : window.innerWidth - box.right - w;
    hud.classList.toggle('snapping', !!snap);
    hud.style.left = Math.round(x) + 'px'; hud.style.top = Math.round(y) + 'px';
    state.side = side; state.y = y;
  }
  function layout(snap) { place(state.side || 'right', state.y, snap); }
  function startAt(ts, keep) { state.startTs = ts; state.accumMs = keep ? state.accumMs : 0; state.runningSince = Date.now(); state.status = 'running'; chrome(); tick(); save(); changed(); }
  function startNow() { startAt(Date.now(), false); }
  function applyPicked() {
    var ts = parseStart($('hudStart').value); if (ts == null) return;
    if (ts > Date.now()) { startAt(ts, false); pause(); return; }
    state.startTs = ts; state.accumMs = Date.now() - ts; state.runningSince = Date.now(); state.status = 'running'; chrome(); tick(); save(); changed();
  }
  function pause() { if (state.status !== 'running') return; state.accumMs = elapsedNow(); state.runningSince = null; state.status = 'paused'; chrome(); tick(); save(); changed(); }
  function resume() { if (state.status === 'idle') return startNow(); if (state.status === 'running') return; state.runningSince = Date.now(); state.status = 'running'; chrome(); tick(); save(); changed(); }
  function stop() { if (state.status === 'idle') return; if (state.status === 'running') state.accumMs = elapsedNow(); state.runningSince = null; state.status = 'stopped'; chrome(); tick(); save(); changed(); }
  function reset() { state.startTs = null; state.accumMs = 0; state.runningSince = null; state.status = 'idle'; $('hudStart').value = timeStr(new Date()); chrome(); tick(); save(); changed(); }
  function toggleMin() { state.minimized = !state.minimized; chrome(); requestAnimationFrame(function () { layout(true); save(); }); }
  function setOn(v) {
    state.on = !!v; if (state.on) build(); chrome(); save(); changed();
    if (state.on) requestAnimationFrame(function () { tick(); layout(false); save(); });
  }
  // put the rounded value into the ticket form's Hours box (opens a new ticket first when no ticket form is open)
  function useHours() {
    var ms = elapsedNow();
    if (state.status === 'idle' && ms <= 0) return toast('Start the timer first, then use it for ticket hours.');
    var val = hoursVal(ms).toFixed(1);
    function fill() {
      var el = document.querySelector('#lt-form [name=hours]'); if (!el) return false;
      el.value = val; el.classList.remove('hours-flash'); void el.offsetWidth; el.classList.add('hours-flash');
      el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true }));
      try { el.focus({ preventScroll: false }); el.scrollIntoView({ block: 'center' }); } catch (e) { }
      toast('Hours set to ' + val + ' from the timer.'); return true;
    }
    if (fill()) return;
    toast('Opening a new load ticket…'); if (window.__fleet && window.__fleet.go) window.__fleet.go('#/load/new'); else location.hash = '#/load/new';
    var tries = 0, t = setInterval(function () { if (fill() || ++tries > 20) clearInterval(t); }, 150);
  }
  /* ---- drag (header). A tap on the minimized pill expands it ---- */
  function onDown(e) {
    if (e.button != null && e.button !== 0) return;
    if (e.target.closest && e.target.closest('button, input, select, textarea, label')) return;
    var r = hud.getBoundingClientRect(); drag = { id: e.pointerId, x: e.clientX, y: e.clientY, left: r.left, top: r.top, moved: false };
    try { hud.setPointerCapture(e.pointerId); } catch (err) { }
  }
  function onMove(e) {
    if (!drag || e.pointerId !== drag.id) return;
    var dx = e.clientX - drag.x, dy = e.clientY - drag.y; if (!drag.moved && dx * dx + dy * dy < 64) return;
    if (!drag.moved) { drag.moved = true; hud.classList.add('dragging'); hud.classList.remove('snapping'); }
    e.preventDefault();
    var box = insets(), w = hud.offsetWidth, h = hud.offsetHeight;
    hud.style.left = Math.round(Math.min(window.innerWidth - box.right - w, Math.max(box.left, drag.left + dx))) + 'px';
    hud.style.top = Math.round(Math.min(window.innerHeight - box.bottom - h, Math.max(box.top, drag.top + dy))) + 'px';
  }
  function onUp(e) {
    if (!drag || e.pointerId !== drag.id) return;
    var moved = drag.moved, target = e.target; hud.classList.remove('dragging'); try { hud.releasePointerCapture(e.pointerId); } catch (err) { } drag = null;
    if (!moved) { if (state.minimized && !(target.closest && target.closest('#hudMin'))) toggleMin(); return; }
    var r = hud.getBoundingClientRect(); place(r.left + r.width / 2 < window.innerWidth / 2 ? 'left' : 'right', r.top, true); save();
  }

  window.FleetTimer = {
    // called by the app after every screen draw: userId = signed-in user's id, or null on the login pages
    attach: function (userId, toastFunction) {
      toastFn = toastFunction || toastFn;
      if (userId !== uid) { uid = userId || null; if (uid) load(); else state = blank(); }
      if (uid && state.on) build();
      if (hud) { chrome(); tick(); requestAnimationFrame(function () { layout(false); }); }
    },
    toggle: function () { if (!uid) return; setOn(!state.on); },
    show: function () { if (uid) setOn(true); }, hide: function () { setOn(false); },
    isOn: function () { return !!(uid && state.on); },
    status: function () { return state.status; },
    elapsedMs: elapsedNow,
    onChange: function (f) { listeners.push(f); },
    useHours: useHours, hoursVal: hoursVal, fmtHMS: fmtHMS
  };
})();
