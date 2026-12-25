/* SafeHer SOS alerts + tracking (SOS automation, part 3) -> window.SafeHerAlerts. Loads after sos-engine.js. Classic script, no dependencies.
   Wraps SafeHerSOS.start / SafeHerSOS.stop (the engine's hooks call them through the property, so this chains in). Real SOS only:
   practice sends its own text from runPractice() and uses no location, map or live location.
   Tasks (each in its own try/catch, none can stop the siren/camera/audio):
   - location loop: first fix at start, then every SafeHerSOS.config.locationEveryMs (getCurrentPosition, high accuracy, 15 s timeout, no logIncident per tick)
   - map: keyless OpenStreetMap embed on the SOS screen, offline fallback = coordinates + Open in Google Maps, "Updated N s ago"
   - Telegram: emergency message (waits <= gpsWaitMs for GPS, follow-up with the link when a fix arrives), live location (live-start, live-update, renew, live-stop once)
   Reads script.js globals: currentLocation, buildMapsLink, buildSOSMessage, displayLocationOnScreen, setupWhatsAppShare. */
(function () {
  'use strict';
  const SOS = window.SafeHerSOS; if (!SOS) return;
  Object.assign(SOS.config, { gpsWaitMs: 8000, locationTimeoutMs: 15000, livePeriodSec: 3600, liveRenewSec: 3480, ageTickMs: 1000, sendRetries: 3, sendRetryMs: 10000, mapDelta: 0.004 });
  const C = SOS.config, $ = id => document.getElementById(id);
  let S = null;                                           /* the running real-SOS alerts session, or null */
  const warn = (w, e) => { try { console.warn('SafeHerAlerts ' + w + ':', e); } catch (x) {} };
  const net = ['offline', 'unreachable', 'timeout', 'upstream', 'rate-limited'];
  const perm = ['not-configured', 'blocked', 'chat-not-found'];
  const REASON = { offline: 'You are offline. Will retry automatically when signal returns.', 'not-configured': 'Telegram is not set up for this version of SafeHer yet.', blocked: 'The contact has blocked the SafeHer bot, so the alert was not sent.', 'chat-not-found': 'The contact must open the SafeHer bot and tap Start again.', 'rate-limited': 'Telegram is busy. Retrying automatically.' };
  const reason = c => REASON[c] || 'Telegram could not be reached. Will retry when connection recovers.';
  const row = (key, state, text) => { try { SOS.row(key, state, text); } catch (e) {} };

  /* a fix that the legacy triggerSOS found is reused when it is fresh (no second race) */
  let legacyFix = null, mine = false;
  const _show = window.displayLocationOnScreen;
  if (typeof _show === 'function') window.displayLocationOnScreen = function (lat, lng) { if (!mine) legacyFix = { lat: Number(lat), lng: Number(lng), acc: null, t: Date.now() }; return _show.apply(this, arguments); };

  /* ---------- map ---------- */
  function buildMap() {
    const ul = document.querySelector('#sos-active .sos-act-list'); if (!ul) return null;
    let box = $('sos-act-map');
    if (!box) {
      box = document.createElement('div'); box.id = 'sos-act-map'; box.className = 'sos-act-map';
      box.innerHTML = '<iframe class="sos-act-map-frame hidden" title="Your live location on a map" loading="lazy" referrerpolicy="no-referrer"></iframe>' +
        '<div class="sos-act-map-fallback"></div><p class="sos-act-map-age" role="status"></p>';
      ul.after(box);
    }
    return { box, frame: box.querySelector('iframe'), fb: box.querySelector('.sos-act-map-fallback'), age: box.querySelector('.sos-act-map-age') };
  }
  function renderMap(s) {
    const m = s.map; if (!m) return;
    const f = s.fix, off = navigator.onLine === false;
    if (!f) { m.frame.classList.add('hidden'); m.fb.textContent = 'Waiting for your location…'; m.fb.classList.remove('hidden'); return; }
    const link = buildMapsLink(f.lat.toFixed(6), f.lng.toFixed(6)), key = f.lat.toFixed(6) + ',' + f.lng.toFixed(6);
    if (off || s.frameFailed) {
      m.frame.classList.add('hidden'); m.fb.classList.remove('hidden'); m.fb.textContent = '';
      const p = document.createElement('div'); p.textContent = 'Lat: ' + f.lat.toFixed(6) + ' | Long: ' + f.lng.toFixed(6);
      const a = document.createElement('a'); a.href = link; a.target = '_blank'; a.rel = 'noopener'; a.className = 'sos-map-link'; a.textContent = 'Open in Google Maps ↗';
      m.fb.append(p, a);
      return;
    }
    m.fb.classList.add('hidden'); m.frame.classList.remove('hidden');
    if (s.frameKey !== key) {                              /* the src changes only on a new fix */
      s.frameKey = key; const d = C.mapDelta;
      m.frame.src = 'https://www.openstreetmap.org/export/embed.html?bbox=' + [f.lng - d, f.lat - d, f.lng + d, f.lat + d].map(n => n.toFixed(6)).join(',') + '&layer=mapnik&marker=' + f.lat.toFixed(6) + ',' + f.lng.toFixed(6);
    }
  }
  function renderAge(s) {
    if (!s.map) return;
    if (s.paused) { s.map.age.textContent = 'Paused while the app is in the background'; return; }
    if (!s.fix) { s.map.age.textContent = ''; return; }
    const n = Math.max(0, Math.round((Date.now() - s.fix.t) / 1000));
    s.map.age.textContent = n < 2 ? 'Updated just now' : 'Updated ' + n + ' s ago';
  }

  /* ---------- location loop ---------- */
  function getFix(s) {
    return new Promise(res => {
      if (legacyFix && Date.now() - legacyFix.t < 5000 && !s.fix) { res(legacyFix); return; }
      if (!navigator.geolocation) { res(null); return; }
      let done = false; const fin = v => { if (!done) { done = true; res(v); } };
      try {
        navigator.geolocation.getCurrentPosition(p => fin({ lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy, t: Date.now() }), () => fin(null), { enableHighAccuracy: true, timeout: C.locationTimeoutMs, maximumAge: 0 });
      } catch (e) { fin(null); }
    });
  }
  function applyFix(s, fix) {
    const first = !s.fix;
    s.fix = fix;
    const lat = fix.lat.toFixed(6), lng = fix.lng.toFixed(6), link = buildMapsLink(lat, lng);
    mine = true;
    try { currentLocation = { lat, lng }; window._currentMapsLink = link; if (typeof setupWhatsAppShare === 'function') setupWhatsAppShare(link); displayLocationOnScreen(lat, lng, link); } catch (e) { warn('apply fix', e); }
    mine = false;
    if (first && typeof window.onSOSLocationFix === 'function') {
      try { window.onSOSLocationFix(lat, lng, link); } catch (e) { warn('sos fix hook', e); }
    }
    renderMap(s); renderAge(s);
    s.fixWaiters.splice(0).forEach(f => f(fix));
    onFixTelegram(s, fix, link);
  }
  async function tick(s) {
    s.tickTimer = null; if (s.over || s.paused) return;
    let fix = null;
    try { fix = await getFix(s); } catch (e) { warn('location', e); }
    if (s.over) return;
    if (fix) applyFix(s, fix);
    else if (s.map) s.map.age.textContent = s.fix ? 'Could not refresh your location. Showing the last one.' : 'Waiting for your location…';
    if (!s.over && !s.paused) s.tickTimer = setTimeout(() => tick(s), C.locationEveryMs);
  }
  const waitFix = (s, ms) => new Promise(res => { if (s.fix) return res(s.fix); const t = setTimeout(() => res(null), ms); s.timers.add(t); s.fixWaiters.push(f => { clearTimeout(t); res(f); }); });

  /* ---------- Telegram ---------- */
  const textNoFix = () => '🚨 EMERGENCY! I need help immediately.\n📍 My location is not available yet. I will send it as soon as I have it.\nPlease call me NOW.';
  function updateAlertRow(s) {
    if (!s || s.over) return;
    if (s.totalAlerts && s.sentChats.size === s.totalAlerts) row('sos-act-tg', 'done', 'Telegram alert sent');
    else if (s.sentChats.size) row('sos-act-tg', 'done', 'Telegram alert reached ' + s.sentChats.size + ' of ' + s.totalAlerts);
    else row('sos-act-tg', 'blocked', reason(s.lastAlertErr));
  }
  async function dispatchAlerts(s, chatIds, retries) {
    if (!s || s.over || !chatIds || !chatIds.length) return;
    let todo = chatIds.slice();
    for (let i = 0; i <= retries && !s.over && todo.length; i++) {
      const fix = s.fix;
      const text = fix ? buildSOSMessage(buildMapsLink(fix.lat.toFixed(6), fix.lng.toFixed(6))) : textNoFix();
      const hadFixThisSend = !!fix;
      const r = await SafeHerTG.send(text, todo); if (s.over) return;
      (r.results || []).forEach(x => {
        if (x.ok) {
          s.sentChats.add(x.chatId);
          if (hadFixThisSend) s.sentWithFix.add(x.chatId);
        } else {
          s.lastAlertErr = x.error;
        }
      });
      const bad = (r.results || []).filter(x => !x.ok);
      todo = bad.filter(x => net.indexOf(x.error) !== -1).map(x => x.chatId);
      if (!r.total || !todo.length) break;
      if (i < retries) await new Promise(ok => { const t = setTimeout(ok, C.sendRetryMs); s.timers.add(t); });
    }
    if (s.over) return;
    s.unsentChatIds = todo;
    updateAlertRow(s);
  }
  async function sendAlert(s) {
    const rec = SafeHerTG.getRecipients();
    s.rec = rec.map(r => ({ chatId: r.chatId, name: r.name, msgId: null, startedAt: 0, dead: false }));
    s.totalAlerts = rec.length;
    s.sentChats = new Set();
    s.sentWithFix = new Set();
    s.unsentChatIds = [];
    s.lastAlertErr = null;
    if (!rec.length) { row('sos-act-tg', 'blocked', 'No Telegram contact is linked. Add one in setup.'); row('sos-act-live', 'blocked', 'Live location needs a linked Telegram contact.'); return; }
    row('sos-act-tg', 'starting', 'Sending the Telegram alert…'); row('sos-act-live', 'starting', 'Starting live location…');
    const fix = await waitFix(s, C.gpsWaitMs); if (s.over) return;
    if (!fix && !s.fix) row('sos-act-live', 'starting', 'Waiting for your location…');
    s.alertSending = true;
    await dispatchAlerts(s, rec.map(r => r.chatId), C.sendRetries);
    s.alertSending = false;
    if (s.over) return;
    s.alertDone = true;
    if (s.fix) followUp(s, s.fix);   /* send link to any chat that only received the no-GPS alert */
  }
  function followUp(s, fix) {
    if (!s || s.over || !s.sentChats || !s.sentChats.size) return;
    const needLink = [...s.sentChats].filter(id => !s.sentWithFix.has(id));
    if (!needLink.length) return;
    needLink.forEach(id => s.sentWithFix.add(id));
    SafeHerTG.send('📍 My location: ' + buildMapsLink(fix.lat.toFixed(6), fix.lng.toFixed(6)), needLink).then(r => {
      if (!r || !r.results) return;
      r.results.forEach(x => { if (!x.ok) s.sentWithFix.delete(x.chatId); });
    }).catch(() => { needLink.forEach(id => s.sentWithFix.delete(id)); });
  }
  async function retryUnsentOnOnline(s) {
    if (!s || s.over || s.alertSending || !s.unsentChatIds || !s.unsentChatIds.length) return;
    s.alertSending = true;
    row('sos-act-tg', 'starting', 'Back online — retrying Telegram alert…');
    await dispatchAlerts(s, s.unsentChatIds.slice(), 1);
    s.alertSending = false;
    if (!s.over && s.fix) followUp(s, s.fix);
  }
  async function liveStart(s, r, fix) {
    const j = await SafeHerTG.api('live-start', { chatId: r.chatId, lat: fix.lat, lng: fix.lng, livePeriod: C.livePeriodSec, accuracy: fix.acc == null ? undefined : Math.min(1500, Math.max(0, Math.round(fix.acc))) });
    if (s.over) { liveStop(r.chatId, j.messageId); return; }
    r.msgId = j.messageId; r.startedAt = Date.now();
  }
  function liveStop(chatId, msgId) { if (msgId != null) SafeHerTG.api('live-stop', { chatId, messageId: msgId }).catch(() => {}); }
  async function liveStep(s, r, fix, link) {
    if (r.dead) return false;
    const acc = fix.acc == null ? undefined : Math.min(1500, Math.max(0, Math.round(fix.acc)));
    try {
      if (r.msgId == null) { await liveStart(s, r, fix); return true; }
      if (Date.now() - r.startedAt >= C.liveRenewSec * 1000) { const old = r.msgId; await liveStart(s, r, fix); liveStop(r.chatId, old); return true; }   /* a new live message before the period ends */
      await SafeHerTG.api('live-update', { chatId: r.chatId, messageId: r.msgId, lat: fix.lat, lng: fix.lng, accuracy: acc });
      return true;
    } catch (e) {
      if (s.over) return false;
      const code = e && e.code;
      r.lastError = code;
      if (perm.indexOf(code) !== -1) {
        r.dead = true; r.msgId = null;
        return false;
      }
      if (code === 'live-expired') {
        r.msgId = null;
        try { await liveStart(s, r, fix); return true; } catch (e2) { r.lastError = e2 && e2.code; }
      }
      /* Keep existing live msgId across transient network drops so a tunnel/elevator blip never tears down the live map pin. */
      if (r.msgId == null && net.indexOf(code) === -1) {
        SafeHerTG.api('send', { chatId: r.chatId, text: '📍 Updated location: ' + link }).catch(() => {});
      }
      return false;
    }
  }
  async function onFixTelegram(s, fix, link) {
    if (!s.rec || !s.rec.length || s.liveBusy) return;
    if (s.alertDone) followUp(s, fix);
    s.liveBusy = true;
    try {
      const results = await Promise.all(s.rec.map(r => liveStep(s, r, fix, link)));
      if (s.over) return;
      const ok = results.filter(Boolean).length;
      if (s.paused) return;
      if (ok === results.length) row('sos-act-live', 'running', 'Live location on Telegram');
      else if (ok) row('sos-act-live', 'running', 'Live location reached ' + ok + ' of ' + results.length);
      else {
        const firstErr = (s.rec.find(r => r.lastError) || {}).lastError;
        row('sos-act-live', 'blocked', perm.indexOf(firstErr) !== -1 ? REASON[firstErr] : 'Live location paused — will retry on next fix.');
      }
    } catch (e) { warn('live', e); } finally { s.liveBusy = false; }
  }

  /* ---------- background: honest "paused" ---------- */
  function onVis() {
    const s = S; if (!s || s.over) return;
    if (document.visibilityState === 'hidden') {
      s.paused = true; clearTimeout(s.tickTimer); s.tickTimer = null; clearInterval(s.ageTimer); s.ageTimer = null;
      if (s.rec && s.rec.length) row('sos-act-live', 'starting', 'Live location paused while the app is in the background');
      renderAge(s);
    } else {
      if (!s.paused) return;
      s.paused = false; renderAge(s);
      s.ageTimer = setInterval(() => renderAge(s), C.ageTickMs);
      tick(s);                                              /* resume with a fresh fix and a live update */
    }
  }

  /* ---------- session ---------- */
  function begin() {
    if (S) return;
    const s = S = { over: false, paused: false, fix: null, rec: null, timers: new Set(), fixWaiters: [], tickTimer: null, ageTimer: null };
    legacyFix = null;
    try { s.map = buildMap(); if (s.map) s.map.box.classList.remove('hidden'); renderMap(s); } catch (e) { warn('map', e); }
    try { if (s.map) { s.map.frame.addEventListener('error', () => { s.frameFailed = true; renderMap(s); }); } } catch (e) {}
    s.onNet = () => {
      if (s.over) return;
      renderMap(s);
      if (navigator.onLine !== false) {
        retryUnsentOnOnline(s);
        if (s.fix && !s.paused) onFixTelegram(s, s.fix, buildMapsLink(s.fix.lat.toFixed(6), s.fix.lng.toFixed(6)));
      }
    };
    window.addEventListener('online', s.onNet); window.addEventListener('offline', s.onNet);
    document.addEventListener('visibilitychange', onVis);
    s.ageTimer = setInterval(() => renderAge(s), C.ageTickMs);
    (async () => { try { await tick(s); } catch (e) { warn('location', e); } })();
    (async () => { try { await sendAlert(s); } catch (e) { warn('telegram', e); row('sos-act-tg', 'blocked', 'Telegram could not be reached. The alert was not sent.'); } })();
  }
  function finish() {
    const s = S; if (!s) return; S = null; s.over = true;
    clearTimeout(s.tickTimer); clearInterval(s.ageTimer); s.timers.forEach(clearTimeout); s.timers.clear(); s.fixWaiters.splice(0).forEach(f => f(null));
    document.removeEventListener('visibilitychange', onVis); window.removeEventListener('online', s.onNet); window.removeEventListener('offline', s.onNet);
    (s.rec || []).forEach(r => { liveStop(r.chatId, r.msgId); r.msgId = null; });   /* live-stop once per live message */
    if (s.map) { s.map.frame.removeAttribute('src'); s.map.frame.classList.add('hidden'); s.map.age.textContent = ''; s.map.box.classList.add('hidden'); }
  }

  const _start = SOS.start, _stop = SOS.stop;
  SOS.start = function () {
    const r = _start.apply(this, arguments);
    try { if (r && r.started && !r.practice) begin(); } catch (e) { warn('start', e); }
    return r;
  };
  SOS.stop = function () {
    try { finish(); } catch (e) { warn('stop', e); }
    return _stop.apply(this, arguments);
  };
  window.SafeHerAlerts = {
    isActive: () => !!S,
    waitForFix: ms => S ? waitFix(S, ms || C.gpsWaitMs) : Promise.resolve(null),
    state: () => S ? { fix: S.fix, paused: S.paused, unsent: (S.unsentChatIds || []).length, live: (S.rec || []).map(r => ({ chatId: r.chatId, msgId: r.msgId, dead: !!r.dead })) } : null
  };
})();
