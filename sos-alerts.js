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
  const REASON = { offline: 'You are offline. The Telegram alert was not sent.', 'not-configured': 'Telegram is not set up for this version of SafeHer yet.', blocked: 'The contact has blocked the SafeHer bot, so the alert was not sent.', 'chat-not-found': 'The contact must open the SafeHer bot and tap Start again.', 'rate-limited': 'Telegram is busy. The alert was not sent.' };
  const reason = c => REASON[c] || 'Telegram could not be reached. The alert was not sent.';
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
    s.fix = fix;
    const lat = fix.lat.toFixed(6), lng = fix.lng.toFixed(6), link = buildMapsLink(lat, lng);
    mine = true;
    try { currentLocation = { lat, lng }; window._currentMapsLink = link; if (typeof setupWhatsAppShare === 'function') setupWhatsAppShare(link); displayLocationOnScreen(lat, lng, link); } catch (e) { warn('apply fix', e); }
    mine = false;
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
  async function sendAlert(s) {
    const rec = SafeHerTG.getRecipients();
    s.rec = rec.map(r => ({ chatId: r.chatId, name: r.name, msgId: null, startedAt: 0 }));
    if (!rec.length) { row('sos-act-tg', 'blocked', 'No Telegram contact is linked. Add one in setup.'); row('sos-act-live', 'blocked', 'Live location needs a linked Telegram contact.'); return; }
    row('sos-act-tg', 'starting', 'Sending the Telegram alert…'); row('sos-act-live', 'starting', 'Starting live location…');
    const fix = await waitFix(s, C.gpsWaitMs); if (s.over) return;
    if (!fix && !s.fix) row('sos-act-live', 'starting', 'Waiting for your location…');
    const text = fix ? buildSOSMessage(buildMapsLink(fix.lat.toFixed(6), fix.lng.toFixed(6))) : textNoFix();
    s.alertHadFix = !!fix;
    /* One alert per chat. A chat that failed on the network (offline, timeout, upstream, rate limit) is retried on its own, up to sendRetries times,
       while chats that already have the alert are left alone; a blocked / unknown chat is final and never holds up the others. */
    let todo = null, sent = 0, total = 0, last = null;   /* todo = chats still to try (null = every chat) */
    for (let i = 0; i <= C.sendRetries && !s.over; i++) {
      const r = await SafeHerTG.send(text, todo); if (s.over) return;
      if (todo === null) total = r.total;
      sent += r.sent;
      const bad = (r.results || []).filter(x => !x.ok); bad.forEach(x => { last = x.error; });
      todo = bad.filter(x => net.indexOf(x.error) !== -1).map(x => x.chatId);
      if (!r.total || !todo.length) break;
      if (i < C.sendRetries) await new Promise(ok => { const t = setTimeout(ok, C.sendRetryMs); s.timers.add(t); });
    }
    if (s.over) return;
    if (total && sent === total) row('sos-act-tg', 'done', 'Telegram alert sent');
    else if (sent) row('sos-act-tg', 'done', 'Telegram alert reached ' + sent + ' of ' + total);
    else row('sos-act-tg', 'blocked', reason(last));
    s.alertDone = true;
    if (!s.alertHadFix && s.fix && sent) followUp(s, s.fix);   /* the fix arrived while the alert was being sent */
  }
  function followUp(s, fix) {
    if (s.followed) return; s.followed = true;
    SafeHerTG.send('📍 My location: ' + buildMapsLink(fix.lat.toFixed(6), fix.lng.toFixed(6))).catch(() => {});
  }
  async function liveStart(s, r, fix) {
    const j = await SafeHerTG.api('live-start', { chatId: r.chatId, lat: fix.lat, lng: fix.lng, livePeriod: C.livePeriodSec, accuracy: fix.acc == null ? undefined : Math.min(1500, Math.max(0, Math.round(fix.acc))) });
    if (s.over) { liveStop(r.chatId, j.messageId); return; }
    r.msgId = j.messageId; r.startedAt = Date.now();
  }
  function liveStop(chatId, msgId) { if (msgId != null) SafeHerTG.api('live-stop', { chatId, messageId: msgId }).catch(() => {}); }
  async function liveStep(s, r, fix, link) {
    const acc = fix.acc == null ? undefined : Math.min(1500, Math.max(0, Math.round(fix.acc)));
    try {
      if (r.msgId == null) { await liveStart(s, r, fix); return true; }
      if (Date.now() - r.startedAt >= C.liveRenewSec * 1000) { const old = r.msgId; await liveStart(s, r, fix); liveStop(r.chatId, old); return true; }   /* a new live message before the period ends */
      await SafeHerTG.api('live-update', { chatId: r.chatId, messageId: r.msgId, lat: fix.lat, lng: fix.lng, accuracy: acc });
      return true;
    } catch (e) {
      if (s.over) return false;
      r.msgId = null;                                       /* next tick starts a fresh live message */
      SafeHerTG.api('send', { chatId: r.chatId, text: '📍 Updated location: ' + link }).catch(() => {});   /* fallback: a fresh location message */
      r.lastError = e && e.code; return false;
    }
  }
  async function onFixTelegram(s, fix, link) {
    if (!s.rec || !s.rec.length || s.liveBusy) return;
    if (s.alertDone && !s.alertHadFix) followUp(s, fix);
    s.liveBusy = true;
    try {
      const results = await Promise.all(s.rec.map(r => liveStep(s, r, fix, link)));
      if (s.over) return;
      const ok = results.filter(Boolean).length;
      if (s.paused) return;
      if (ok === results.length) row('sos-act-live', 'running', 'Live location on Telegram');
      else if (ok) row('sos-act-live', 'running', 'Live location reached ' + ok + ' of ' + results.length);
      else row('sos-act-live', 'blocked', ['not-configured', 'blocked', 'chat-not-found'].indexOf(s.rec[0].lastError) !== -1 ? REASON[s.rec[0].lastError] : 'Live location could not start on Telegram.');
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
    try { s.map = buildMap(); renderMap(s); } catch (e) { warn('map', e); }
    try { if (s.map) { s.map.frame.addEventListener('error', () => { s.frameFailed = true; renderMap(s); }); } } catch (e) {}
    s.onNet = () => { if (!s.over) renderMap(s); };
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
    if (s.map) { s.map.frame.removeAttribute('src'); s.map.frame.classList.add('hidden'); s.map.age.textContent = ''; }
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
  window.SafeHerAlerts = { isActive: () => !!S, state: () => S ? { fix: S.fix, paused: S.paused, live: (S.rec || []).map(r => ({ chatId: r.chatId, msgId: r.msgId })) } : null };
})();
