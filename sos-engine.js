/* SafeHer SOS device engine (SOS automation, part 2) -> window.SafeHerSOS. Loads after ui.js. Classic script, no dependencies.
   One session = siren (first 3 s), then audio recording (next 30 s, never overlapping the siren) + camera + Wake Lock. Every task runs on its own and in its own try/catch: one failing never stops the others.
   SafeHerSOS.start({practice}) is idempotent; SafeHerSOS.stop() ends everything and is called from closeSOSActive.
   Hooks (all wrap, nothing in script.js is edited): triggerSOS (covers the Home button, the safety timer and press-S-three-times),
   closeSOSActive, captureEvidenceAuto (no-op while a session runs). ui.js calls start({practice:true}) from runPractice().
   Reads script.js globals: playSOSAlarm, sosAlarmPlaying, sosAlarmInterval, sosAlarmOscillators, savedRecordings, renderRecordings. */
(function () {
  'use strict';

  /* One config object. locationEveryMs is declared for part 3 (location loop); nothing here uses it yet. */
  const CONFIG = { sirenMs: 3000, mediaSeconds: 30, photoEveryMs: 3000, locationEveryMs: 30000, settleMs: 400, frameWaitMs: 1500 };

  const $ = id => document.getElementById(id);
  const ENDED = { ended: true };                       /* thrown inside a task when the session ended while it was waiting */
  let session = null, wake = null;
  /* After the 3 s siren a repeat trigger (voice word, safety timer, S x3) must not sound the siren over the recording. Wrapped here; script.js is untouched. */
  const LEGACY_SIREN = window.playSOSAlarm;
  if (typeof LEGACY_SIREN === 'function') window.playSOSAlarm = function () { if (session && session.sirenOver) return; return LEGACY_SIREN.apply(this, arguments); };
  const ORIG_SIREN = window.playSOSAlarm;

  /* ---------- small helpers ---------- */
  const warn = (what, e) => { try { console.warn('SafeHerSOS ' + what + ':', e); } catch (x) {} };
  const isPerm = e => !!e && /^(NotAllowedError|SecurityError|PermissionDeniedError)$/.test(e.name || '');
  function release(sentinel) { try { const r = sentinel && sentinel.release && sentinel.release(); if (r && r.catch) r.catch(() => {}); } catch (e) {} }
  function stopStream(st) { try { st.getTracks().forEach(t => { try { t.stop(); } catch (e) {} }); } catch (e) {} }
  const pad = n => String(n).padStart(2, '0');
  const stamp = d => d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds());

  /* sleep that the session can cut short: stop() clears the timer and resolves it */
  function sleep(s, ms) {
    return new Promise(res => {
      const item = { res };
      item.t = setTimeout(() => { s.sleepers.delete(item); res(); }, Math.max(0, ms));
      s.sleepers.add(item);
    });
  }

  /* mobile: userAgentData.mobile, or a coarse pointer with touch */
  function isMobile() {
    try { if (navigator.userAgentData && navigator.userAgentData.mobile === true) return true; } catch (e) {}
    try { return !!(window.matchMedia && matchMedia('(pointer: coarse)').matches && (navigator.maxTouchPoints > 0 || 'ontouchstart' in window)); } catch (e) { return false; }
  }

  /* A permission that is already denied must never cost a wait or a prompt */
  async function permDenied(name) {
    try { if (!navigator.permissions || !navigator.permissions.query) return false; return (await navigator.permissions.query({ name })).state === 'denied'; } catch (e) { return false; }
  }

  /* ---------- SOS screen rows ---------- */
  const ROW_IDS = { siren: 'sos-act-siren', camera: 'sos-act-cam', audio: 'sos-act-mic' };
  function list() { return document.querySelector('#sos-active .sos-act-list'); }
  /* state: starting | running | done | blocked. .done is the existing ticked style. Creates the row if it is missing. */
  function row(key, state, text) {
    const id = ROW_IDS[key] || key, ul = list(); if (!ul) return null;
    let li = $(id);
    if (!li && key === 'siren' && ul.firstElementChild && !ul.firstElementChild.id) { li = ul.firstElementChild; li.id = id; }   /* adopt the static "Alarm sounded" row */
    if (!li) { li = document.createElement('li'); li.id = id; ul.appendChild(li); }
    li.className = state; li.dataset.state = state;
    if (text != null && li._txt !== text) { li._txt = text; li.textContent = text; }
    return li;
  }
  const blocked = (key, text) => { row(key, 'blocked', text); };

  function applyMode(practice) {
    const el = $('sos-active'); if (!el) return;
    el.classList.toggle('is-practice', !!practice);
    const t = $('sos-act-title'), b = el.querySelector('.sos-act-safe');
    if (t) t.textContent = practice ? 'Practice run' : 'SOS is active';
    if (b) b.textContent = practice ? 'End practice' : "I'm safe, end SOS";
    if (practice) {
      ['sos-act-tg', 'sos-act-live', 'sos-act-map'].forEach(id => { const n = $(id); if (n) n.classList.add('hidden'); });
      const loc = $('sos-act-loc'), call = $('sos-act-call');
      if (loc) { loc.className = 'done'; loc.dataset.state = 'done'; loc.textContent = 'Practice mode (location not sent)'; }
      if (call) { call.className = 'done'; call.dataset.state = 'done'; call.textContent = 'Practice mode (no call placed)'; }
    } else {
      ['sos-act-tg', 'sos-act-live', 'sos-act-map'].forEach(id => { const n = $(id); if (n) n.classList.remove('hidden'); });
    }
    note('');
  }
  /* practice only: the practice result text (the toast sits under the SOS screen) */
  function note(text) {
    const el = $('sos-active'); if (!el) return;
    let p = $('sos-act-note');
    if (!p) { const ul = list(); if (!ul) return; p = document.createElement('p'); p.id = 'sos-act-note'; p.className = 'sos-act-note'; p.setAttribute('role', 'status'); ul.after(p); }
    p.textContent = text || '';
  }
  function showScreen(reopen) {
    const el = $('sos-active'); if (!el) return;
    if (!el.classList.contains('hidden')) { if (!reopen) return; el.classList.add('hidden'); }
    if (typeof window.openSOSActive === 'function') window.openSOSActive(); else el.classList.remove('hidden');
  }

  /* ---------- 1. siren: ONE play of playSOSAlarm(), cut at CONFIG.sirenMs (3 s). audioTask waits for it, so the recording is the room, not the alarm ---------- */
  function stopSOSAlarm() {
    try { (typeof sosAlarmOscillators !== 'undefined' ? sosAlarmOscillators : []).forEach(o => { try { o.stop(); } catch (e) {} try { o.disconnect(); } catch (e) {} }); } catch (e) {}
    try { if (typeof sosAlarmInterval !== 'undefined' && sosAlarmInterval) clearInterval(sosAlarmInterval); } catch (e) {}
    try { if (window._sosAlarmStopTimer) { clearTimeout(window._sosAlarmStopTimer); window._sosAlarmStopTimer = null; } } catch (e) {}
    try { sosAlarmOscillators = []; sosAlarmInterval = null; sosAlarmPlaying = false; } catch (e) {}
  }
  async function sirenTask(s) {
    row('siren', 'starting', 'Starting the siren…');
    const giveUpAt = s.startedAt + CONFIG.sirenMs;                  /* not sounding inside the first 3 s: stop trying, the recording must not wait for it */
    let mine = [], playing = false;
    const arm = ms => { s.sirenTimer = setTimeout(step, Math.max(0, ms)); };
    const retry = (e, ms) => { if (e) warn('siren', e); arm(Math.min(ms, giveUpAt - Date.now())); };
    function finish(ok) {
      s.sirenTimer = null; s.sirenOver = true;
      try { mine.forEach(o => { try { o.stop(); } catch (e) {} try { o.disconnect(); } catch (e) {} }); } catch (e) {}   /* this run's own oscillator, even if script.js's 5 s timer already forgot it */
      stopSOSAlarm();
      row('siren', ok ? 'done' : 'blocked', ok ? 'Alarm sounded' : 'Siren could not start');
      s.sirenEnd();                                                  /* releases audioTask */
    }
    function step() {
      s.sirenTimer = null;
      if (s.over) return;
      if (playing) return finish(true);                              /* the 3 s are up */
      if (Date.now() >= giveUpAt) return finish(false);
      if (typeof sosAlarmPlaying !== 'undefined' && sosAlarmPlaying) return arm(40);            /* an earlier siren still holds script.js's flag */
      try { playSOSAlarm(); } catch (e) { return retry(e, 1000); }
      if (window.playSOSAlarm === ORIG_SIREN && typeof sosAlarmPlaying !== 'undefined' && !sosAlarmPlaying) return retry(null, 1000);   /* the real function swallowed an error */
      try { mine = (typeof sosAlarmOscillators !== 'undefined' ? sosAlarmOscillators : []).slice(); } catch (e) {}
      playing = true;
      row('siren', 'running', 'Siren sounding');
      arm(CONFIG.sirenMs);
    }
    step();
    await s.endP;
  }

  /* ---------- 2. camera: PC one stream; mobile alternates rear/front ---------- */
  function makeVideo(s) {
    const v = document.createElement('video');
    v.className = 'sos-cam-video'; v.muted = true; v.autoplay = true; v.setAttribute('playsinline', ''); v.setAttribute('aria-hidden', 'true'); v.tabIndex = -1;
    document.body.appendChild(v); s.videos.add(v); return v;
  }
  async function openStream(s, constraints) {
    const st = await navigator.mediaDevices.getUserMedia(constraints);
    if (s.over) { stopStream(st); throw ENDED; }
    s.streams.add(st); return st;
  }
  function closeStream(s, st) { stopStream(st); s.streams.delete(st); }
  async function attach(s, video, st, settle) {
    video.srcObject = st;
    await Promise.race([new Promise(res => { video.onloadeddata = res; if (video.readyState >= 2) res(); }), sleep(s, CONFIG.frameWaitMs)]);
    if (s.over) throw ENDED;
    try { await video.play(); } catch (e) {}
    if (settle) { await sleep(s, CONFIG.settleMs); if (s.over) throw ENDED; }
  }
  function addPhoto(s, dataUrl, side, n) {
    const gallery = $('evidence-photo-gallery'); if (!gallery) return;
    const name = 'safeher-sos-' + stamp(new Date(s.startedAt)) + '-' + side + '-' + n + '.jpg';
    const createdAt = new Date().toLocaleString('en-IN');
    if (window.SafeHerEvidence && typeof window.SafeHerEvidence.addPhotoToUI === 'function') {
      window.SafeHerEvidence.addPhotoToUI({ id: Date.now() + n, name, dataUrl, side, createdAt }, true);
      return;
    }
    const item = document.createElement('div'); item.className = 'evidence-photo-item';
    const img = document.createElement('img'); img.className = 'evidence-photo'; img.src = dataUrl;
    img.alt = (side === 'front' ? 'Front' : 'Back') + ' camera photo ' + n;
    const a = document.createElement('a'); a.className = 'evidence-action-btn'; a.href = dataUrl; a.download = name; a.textContent = 'Save photo ' + n;
    item.append(img, a); gallery.appendChild(item);           /* append: photos already there stay */
    const photoEl = $('evidence-photo'), dlEl = $('photo-download'), tsEl = $('photo-timestamp');
    if (photoEl) { photoEl.src = dataUrl; photoEl.classList.add('hidden'); }
    if (dlEl) { dlEl.href = dataUrl; dlEl.download = name; }
    if (tsEl) tsEl.textContent = createdAt;
    ['evidence-results', 'photo-result'].forEach(id => { const el = $(id); if (el) el.classList.remove('hidden'); });
  }
  async function cameraTask(s) {
    row('camera', 'starting', 'Starting the camera…');
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return blocked('camera', 'No working camera found.');
    if (await permDenied('camera')) return blocked('camera', 'Camera blocked. Allow it in your browser settings.');
    if (s.over) return;
    const mobile = isMobile(), bad = {}, video = makeVideo(s), mediaMs = CONFIG.mediaSeconds * 1000;
    let stream = null, count = 0, t0 = 0, permBlocked = false;
    const closeCur = () => { if (stream) { closeStream(s, stream); stream = null; video.srcObject = null; } };
    const sideOf = (st, asked) => { let f; try { f = st.getVideoTracks()[0].getSettings().facingMode; } catch (e) {} return (f || asked) === 'environment' ? 'back' : 'front'; };
    async function shoot(k) {
      let asked = null;
      if (!mobile) {                                                       /* PC: one stream for the whole window */
        if (!stream) { stream = await openStream(s, { video: { width: 640, height: 480 } }); if (!t0) t0 = Date.now(); await attach(s, video, stream, true); }
      } else {
        closeCur();                                                        /* the old track is stopped before the next opens */
        const pref = k % 2 === 0 ? 'environment' : 'user';
        for (const f of [pref, pref === 'user' ? 'environment' : 'user']) {
          if (bad[f]) continue;
          try { stream = await openStream(s, { video: { facingMode: f, width: 640, height: 480 } }); }
          catch (e) { if (e === ENDED) throw e; if (isPerm(e)) { permBlocked = true; throw e; } bad[f] = true; continue; }   /* that camera does not work: use the other one from now on */
          asked = f; if (!t0) t0 = Date.now();
          await attach(s, video, stream, true); break;
        }
        if (!stream) return null;
      }
      if (video.readyState < 2 || !video.videoWidth) return null;          /* no frame yet: skip this slot rather than save a black photo */
      const c = document.createElement('canvas'); c.width = video.videoWidth || 640; c.height = video.videoHeight || 480;
      c.getContext('2d').drawImage(video, 0, 0, c.width, c.height);
      return { url: c.toDataURL('image/jpeg', 0.7), side: sideOf(stream, asked) };
    }
    try {
      for (let k = 0; ; k++) {
        if (k > 0) {
          if (!t0) break;
          const due = t0 + k * CONFIG.photoEveryMs;
          if (due >= t0 + mediaMs) break;
          await sleep(s, due - Date.now()); if (s.over) throw ENDED;
        }
        const shot = await shoot(k);
        if (shot) { count++; addPhoto(s, shot.url, shot.side, count); row('camera', 'running', 'Taking photos, ' + count + ' so far'); }
        else if (bad.environment && bad.user) break;
        else if (!mobile && !stream) break;
        else if (mobile && !stream && !t0) break;
      }
      const rest = t0 + mediaMs - Date.now(); if (t0 && rest > 0) await sleep(s, rest);
      if (s.over) throw ENDED;
      closeCur(); video.remove(); s.videos.delete(video);
      count ? row('camera', 'done', count + (count === 1 ? ' photo saved' : ' photos saved')) : blocked('camera', 'No working camera found.');
    } catch (e) {
      if (e === ENDED) throw e;
      warn('camera', e); closeCur();
      if (count) row('camera', 'done', count + (count === 1 ? ' photo saved' : ' photos saved'));
      else blocked('camera', permBlocked || isPerm(e) ? 'Camera blocked. Allow it in your browser settings.' : 'No working camera found.');
    }
  }

  /* ---------- 3. audio: opens when the siren has stopped, then 30 s with MediaRecorder, then stop and save to the Recorder list ---------- */
  function saveRecording(rec, chunks, startedAt) {
    if (!chunks.length) return false;
    const mime = rec.mimeType || 'audio/webm', blob = new Blob(chunks, { type: mime });
    if (!blob.size) return false;
    const url = URL.createObjectURL(blob), dt = new Date(startedAt);
    const ext = mime.indexOf('mp4') !== -1 ? 'm4a' : mime.indexOf('ogg') !== -1 ? 'ogg' : 'webm';
    const item = { id: Date.now(), name: 'safeher-sos-audio-' + stamp(dt) + '.' + ext, url, blob, durationSec: Math.max(1, Math.round((Date.now() - startedAt) / 1000)), createdAt: dt.toLocaleString('en-IN') };
    savedRecordings.unshift(item);
    if (savedRecordings.length > 20) {
      const removed = savedRecordings.pop();
      URL.revokeObjectURL(removed.url);
      if (window.SafeHerEvidence && typeof window.SafeHerEvidence.deleteAudio === 'function') window.SafeHerEvidence.deleteAudio(removed.id);
    }
    if (window.SafeHerEvidence && typeof window.SafeHerEvidence.saveAudio === 'function') window.SafeHerEvidence.saveAudio(item);
    renderRecordings();
    return true;
  }
  async function audioTask(s) {
    row('audio', 'starting', 'Audio recording starts after the siren');
    await Promise.race([s.sirenP, s.endP]);                            /* siren first (3 s), then the microphone: the alarm must not drown the voice */
    if (s.over) return;
    row('audio', 'starting', 'Starting the microphone…');
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof MediaRecorder === 'undefined') return blocked('audio', 'Microphone could not start.');
    if (await permDenied('microphone')) return blocked('audio', 'Microphone blocked. Allow it in your browser settings.');
    if (s.over) return;
    let stream;
    try { stream = await openStream(s, { audio: { echoCancellation: true, noiseSuppression: true } }); }
    catch (e) { if (e === ENDED) throw e; warn('audio', e); return blocked('audio', isPerm(e) ? 'Microphone blocked. Allow it in your browser settings.' : 'Microphone could not start.'); }
    let rec; const chunks = [], startedAt = Date.now();
    try {
      let mime = ''; for (const m of ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus']) { if (MediaRecorder.isTypeSupported(m)) { mime = m; break; } }
      rec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
      rec.ondataavailable = e => { if (e.data && e.data.size > 0) chunks.push(e.data); };
      rec.onstop = () => { try { saveRecording(rec, chunks, startedAt); } catch (e) { warn('audio save', e); } };   /* also runs when SOS ends early: what was recorded is kept */
      rec.start(1000);
    } catch (e) { warn('audio', e); closeStream(s, stream); return blocked('audio', 'Microphone could not start.'); }
    s.recorder = rec;
    row('audio', 'running', 'Recording audio');
    await sleep(s, CONFIG.mediaSeconds * 1000);
    if (s.over) throw ENDED;
    try { if (rec.state !== 'inactive') rec.stop(); } catch (e) { warn('audio', e); }
    closeStream(s, stream); s.recorder = null;
    row('audio', 'done', 'Audio saved');
  }

  /* ---------- Wake Lock: keep the screen on while SOS runs, re-request when the tab is visible again ---------- */
  async function lock() {
    const s = session; if (!s || !navigator.wakeLock || !navigator.wakeLock.request) return;
    try {
      const sentinel = await navigator.wakeLock.request('screen');
      if (session !== s) { release(sentinel); return; }
      const prev = wake; wake = sentinel;
      if (prev && prev !== sentinel && !prev.released) release(prev);
    } catch (e) { /* denied or unsupported: SOS goes on without it */ }
  }
  const onVisible = () => { if (document.visibilityState === 'visible') lock(); };

  /* ---------- session controller ---------- */
  function guard(s, name, fn) {
    return (async () => { try { await fn(s); } catch (e) { if (e !== ENDED) warn(name, e); } })();
  }
  function start(opts) {
    const practice = !!(opts && opts.practice);
    let reopen = false;
    if (session) {
      if (session.practice === practice || !session.practice) return { started: false, practice: session.practice };   /* idempotent; a practice run never replaces a real SOS */
      end(); reopen = true;                                                /* a real SOS replaces a running practice run */
    }
    /* Real SOS preempts fake call, translator mic, and ongoing long audio recording (saving what was recorded) */
    if (!practice) {
      try { if (typeof window.preemptForSOS === 'function') window.preemptForSOS(); } catch (e) { warn('preempt', e); }
    }
    const s = session = { practice, startedAt: Date.now(), over: false, sleepers: new Set(), streams: new Set(), videos: new Set(), recorder: null, sirenTimer: null, sirenOver: false };
    s.endP = new Promise(r => { s.endResolve = r; });
    s.sirenP = new Promise(r => { s.sirenEnd = r; });
    try { showScreen(reopen); applyMode(practice); } catch (e) { warn('screen', e); }
    document.addEventListener('visibilitychange', onVisible);
    s.settled = Promise.allSettled([guard(s, 'siren', sirenTask), guard(s, 'camera', cameraTask), guard(s, 'audio', audioTask), guard(s, 'wake lock', lock)]);
    return { started: true, practice };
  }
  function end() {
    const s = session; if (!s) return false;
    session = null; s.over = true;
    document.removeEventListener('visibilitychange', onVisible);
    s.sleepers.forEach(i => { clearTimeout(i.t); i.res(); }); s.sleepers.clear();
    if (s.sirenTimer) { clearTimeout(s.sirenTimer); s.sirenTimer = null; }
    stopSOSAlarm();
    try { if (s.recorder && s.recorder.state !== 'inactive') s.recorder.stop(); } catch (e) {}
    s.recorder = null;
    s.streams.forEach(stopStream); s.streams.clear();
    s.videos.forEach(v => { try { v.srcObject = null; } catch (e) {} v.remove(); }); s.videos.clear();
    if (!s.practice) { const pop = $('call-options-popup'); if (pop) pop.remove(); }
    const w = wake; wake = null; release(w);
    s.endResolve();
    return true;
  }
  function state() {
    const rows = {}; Object.keys(ROW_IDS).forEach(k => { const li = $(ROW_IDS[k]); rows[k] = li ? li.dataset.state || '' : ''; });
    return { active: !!session, practice: !!(session && session.practice), rows };
  }

  window.stopSOSAlarm = stopSOSAlarm;
  window.SafeHerSOS = { config: CONFIG, start, stop: end, isActive: () => !!session, state, row, note, settled: () => session ? session.settled : Promise.resolve([]) };

  /* ---------- hooks: wrap, never edit script.js ---------- */
  const _trigger = window.triggerSOS, _close = window.closeSOSActive, _auto = window.captureEvidenceAuto;
  if (typeof _trigger === 'function') window.triggerSOS = function () {
    try { window.SafeHerSOS.start({ practice: false }); } catch (e) { warn('start', e); }   /* first: legacy captureEvidenceAuto() inside triggerSOS must already see the session. Never block the SOS itself. */
    return _trigger.apply(this, arguments);
  };
  if (typeof _close === 'function') window.closeSOSActive = function () {
    try { window.SafeHerSOS.stop(); } catch (e) { warn('stop', e); }
    return _close.apply(this, arguments);
  };
  if (typeof _auto === 'function') window.captureEvidenceAuto = function () { return session ? Promise.resolve() : _auto.apply(this, arguments); };
})();
