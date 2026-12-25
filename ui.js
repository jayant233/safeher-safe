/* SafeHer UI v2 — behaviour layer. Loads AFTER script.js; wraps/overrides functions, never edits script.js.
   Overrides: renderContacts, addContact, deleteContact, displayLocationOnScreen, updateTimerDisplay, endFakeCall, renderIncidents, showStatus (strips emoji), setTranslatorState, setListenButton. Adds: openSettings, setPref, openOnboarding, swapLanguages, requestSOS, cancelSOS, undoDelete, closeSOSActive, shareFromSOS, answerFakeCall. */
(function () {
  const $ = id => document.getElementById(id);
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const I = d => '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + d + '</svg>';
  const P = {
    call: '<path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2z"/>',
    star: '<path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.8 6.8 19.6l1-5.8L3.5 9.7l5.9-.9L12 3.5z"/>',
    trash: '<path d="M4 7h16M9 7V4h6v3M6.5 7l1 13h9l1-13M10 11v5M14 11v5"/>',
    users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6"/><path d="M16 4.6a3.5 3.5 0 0 1 0 6.8M18.5 14.4c1.9.8 3 2.6 3 5.6"/>'
  };
  const fmt = p => p.length === 10 ? p.slice(0, 5) + ' ' + p.slice(5) : '+' + p;
  const hue = n => [...n].reduce((a, c) => a + c.charCodeAt(0), 0) * 47 % 360;
  const buzz = ms => { try { LS.get('safeher_vibrate', '1') !== '0' && navigator.vibrate && navigator.vibrate(ms); } catch (e) {} };

  /* Home status chips */
  function updateStatus() {
    let n = 0, loc = false;
    try { n = getContacts().length; } catch (e) {}
    try { loc = !!currentLocation; } catch (e) {}
    const a = $('chip-contacts'), b = $('chip-loc');
    if (!a || !b) return;
    a.className = 'chip ' + (n ? 'ok' : 'warn');
    a.lastElementChild.textContent = n ? n + (n > 1 ? ' contacts ready' : ' contact ready') : 'Add an emergency contact';
    b.className = 'chip ' + (loc ? 'ok' : '');
    b.lastElementChild.textContent = loc ? 'Location ready' : 'Check my location';
  }

  /* SOS with a three-second cancel window (accidental taps no longer call/alert instantly) */
  let timer = null, left = 0, practiceMode = false;
  const hideCountdown = () => { clearInterval(timer); timer = null; $('sos-countdown').classList.add('hidden'); };
  window.requestSOS = function (practice) {
    if (timer) return;
    practiceMode = practice === true;
    try { getAudioContext(); } catch (e) {}          // unlock audio while we still have the user's tap
    left = 3; $('sos-count').textContent = left;
    $('sos-cd-title').textContent = practiceMode ? 'Practice run. SOS in' : 'Sending SOS in';
    $('sos-countdown').classList.remove('hidden'); $('sos-cancel-btn').focus(); buzz(60);
    timer = setInterval(() => {
      left--;
      if (left > 0) { $('sos-count').textContent = left; buzz(40); }
      else { hideCountdown(); if (practiceMode) { practiceMode = false; runPractice(); } else { triggerSOS(); openSOSActive(); } }
    }, 1000);
  };
  window.cancelSOS = function () { practiceMode = false; hideCountdown(); showStatus('SOS cancelled. Nothing was sent.', 'success'); };

  /* Practice SOS (SOS automation, part 1): the real flow with a practice message only.
     Sends a Telegram practice text and shows the call options; never triggerSOS, Fast2SMS, logIncident or a call. */
  const PRACTICE_TEXT = '\uD83E\uDDEA SafeHer practice run \u2014 this is only a test, not an emergency. No action needed.';
  let practicePopup = null;                                   /* the call-options popup shown by a practice run; null otherwise */
  const practiceOn = () => !!(practicePopup && practicePopup.isConnected);
  const _sendWA = window.sendWhatsAppSOS, _trigger = window.triggerSOS;
  window.sendWhatsAppSOS = function (waNumber) {              /* flag off: identical to script.js */
    if (!practiceOn()) return _sendWA.apply(this, arguments);
    window.open('https://wa.me/' + waNumber + '?text=' + encodeURIComponent(PRACTICE_TEXT), '_blank');
    showStatus('Opening WhatsApp for ' + waNumber + '...', 'success', 4000);
  };
  window.triggerSOS = function () { practicePopup = null; return _trigger.apply(this, arguments); };  /* a real SOS ends the practice flag */
  function practiceMessage(r, hasContact) {
    const net = ['offline', 'unreachable', 'timeout', 'not-configured', 'upstream'].indexOf(r.error) !== -1;
    const t = !r.total ? 'No Telegram contact is linked, so nothing was sent on Telegram.'
      : r.sent === r.total ? 'A practice message was sent on Telegram.'
      : r.sent ? 'A practice message reached ' + r.sent + ' of ' + r.total + ' on Telegram.'
      : net ? 'Telegram could not be reached, so nothing was sent on Telegram.' : 'Telegram did not accept the message, so nothing was sent on Telegram.';
    return ['Practice complete.', t, hasContact ? '' : 'Add a trusted contact to try the call options.', 'No SMS was sent and no call was made.'].filter(Boolean).join(' ');
  }
  function runPractice() {
    if (window.SafeHerSOS) SafeHerSOS.start({ practice: true });   /* SOS automation part 2: siren, camera, audio (the popup and Telegram text below are unchanged) */
    const contact = getPrimaryContact();
    const sent = window.SafeHerTG ? SafeHerTG.send(PRACTICE_TEXT) : Promise.resolve({ total: 0, sent: 0, failed: 0, error: 'unreachable' });
    let pop = null, msg = null;
    practicePopup = null;
    if (contact) { showCallOptions(contact); pop = $('call-options-popup'); practicePopup = pop; }
    const flush = () => { if (msg && !(pop && pop.isConnected)) showStatus(msg, 'success', 9000); };   /* the popup covers the toast, so wait for it to close */
    if (pop) new MutationObserver((m, o) => { if (!pop.isConnected) { o.disconnect(); if (practicePopup === pop) practicePopup = null; flush(); } }).observe(document.body, { childList: true });
    sent.then(r => { msg = practiceMessage(r, !!contact); const slot = $('ob-practice-result'); if (slot) slot.textContent = msg; if (window.SafeHerSOS) SafeHerSOS.note(msg); flush(); });
  }
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && timer) cancelSOS(); });

  /* Contacts list: safe rendering, avatars, call button, friendly empty state */
  const telHref = p => typeof window.formatTelHref === 'function' ? window.formatTelHref(p) : (String(p).replace(/\D/g, '').length > 10 ? '+' + String(p).replace(/\D/g, '') : String(p).replace(/\D/g, ''));
  window.renderContacts = function () {
    const list = getContacts(), el = $('contacts-list');
    el.innerHTML = list.length ? list.map(c => `
      <div class="contact-item${c.isPrimary ? ' primary-contact' : ''}">
        <div class="contact-avatar" style="--h:${hue(c.name)}">${esc(c.name.charAt(0).toUpperCase())}</div>
        <div class="contact-info">
          <div class="contact-name"><span>${esc(c.name)}</span>${c.isPrimary ? '<span class="primary-badge">Primary</span>' : ''}</div>
          <div class="contact-phone">${fmt(c.phone)}</div>
        </div>
        <div class="contact-actions">
          <a class="contact-action-btn" href="tel:${esc(telHref(c.phone))}" aria-label="Call ${esc(c.name)}">${I(P.call)}</a>
          ${c.isPrimary ? '' : `<button class="contact-action-btn" onclick="setPrimaryContact(${JSON.stringify(c.id).replace(/"/g, '&quot;')})" aria-label="Make ${esc(c.name)} primary">${I(P.star)}</button>`}
          <button class="contact-action-btn danger" onclick="deleteContact(${JSON.stringify(c.id).replace(/"/g, '&quot;')})" aria-label="Remove ${esc(c.name)}">${I(P.trash)}</button>
        </div>
        ${tgRow(c)}
      </div>`).join('')
      : `<div class="empty">${I(P.users)}<h4>No emergency contacts yet</h4><p>Add someone you trust. They get your location when you press SOS.</p></div>`;
    updateStatus();
  };

  /* Add contact: inline validation instead of a distant toast */
  const origAdd = window.addContact;
  window.addContact = function () {
    const name = $('contact-name'), ph = $('contact-phone'), digits = ph.value.replace(/\D/g, '');
    let msg = '';
    name.classList.remove('invalid'); ph.classList.remove('invalid');
    if (!name.value.trim()) { msg = 'Enter a name, like "Mom".'; name.classList.add('invalid'); name.focus(); }
    else if (digits.length < 7 || digits.length > 15) { msg = 'Enter a valid phone number (7–15 digits).'; ph.classList.add('invalid'); ph.focus(); }
    $('contact-error').textContent = msg;
    if (!msg) origAdd();
  };

  /* Delete with undo */
  let snapshot = null, undoTimer = null, tgSnap = null;
  window.deleteContact = function (id) {
    const prev = getContacts(), gone = prev.find(c => String(c.id) === String(id));
    if (!gone) return;
    const next = prev.filter(c => String(c.id) !== String(id));
    if (gone.isPrimary && next.length) next[0].isPrimary = true;
    if (cts && String(cts.c.id) === String(id)) ctClose();
    tgSnap = window.SafeHerTG ? SafeHerTG.detach(gone.id) : null;   /* its Telegram link and waiting invite go with it (Undo restores them) */
    snapshot = prev; saveContacts(next); renderContacts();
    if (typeof window.refreshShareCardIfOpen === 'function') window.refreshShareCardIfOpen();
    $('undo-text').textContent = gone.name + ' removed';
    $('undo-bar').classList.remove('hidden');
    clearTimeout(undoTimer); undoTimer = setTimeout(() => $('undo-bar').classList.add('hidden'), 6000);
  };
  window.undoDelete = function () {
    if (!snapshot) return;
    saveContacts(snapshot); snapshot = null;
    if (tgSnap && window.SafeHerTG) SafeHerTG.restore(tgSnap); tgSnap = null;
    renderContacts();
    if (typeof window.refreshShareCardIfOpen === 'function') window.refreshShareCardIfOpen();
    $('undo-bar').classList.add('hidden'); clearTimeout(undoTimer);
  };

  /* Keep the location chip in sync whenever script.js finds a location */
  const origShow = window.displayLocationOnScreen;
  if (origShow) window.displayLocationOnScreen = function () { const r = origShow.apply(this, arguments); updateStatus(); sosLocFound(); return r; };


  /* ── Phase 3 ── */
  P.clip = '<rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4h6v3H9zM9 12h6M9 16h4"/>';

  /* Full-screen "SOS active" state shown after the countdown */
  let sosLocTimer = null;
  function openSOSActive() {
    if (!$('sos-active').classList.contains('hidden')) return;      /* SOS automation part 2: SafeHerSOS.start() may already have opened it */
    const c = (typeof getPrimaryContact === 'function') && getPrimaryContact(), l = $('sos-act-loc');
    $('sos-act-call').textContent = c ? 'Calling ' + c.name : 'No contact to call. Add one in Contacts.';
    l.className = ''; l.textContent = 'Finding your location…';
    $('sos-active').classList.remove('hidden'); buzz([200, 100, 200]);
    clearTimeout(sosLocTimer);
    sosLocTimer = setTimeout(() => { if (!l.classList.contains('done')) l.textContent = 'Location not found. Call 112 or share it manually.'; }, 12000);
  }
  window.openSOSActive = openSOSActive;                       /* SOS automation part 2: sos-engine.js shows the SOS screen on every start path */
  function sosLocFound() {
    const l = $('sos-act-loc');
    if (l && !$('sos-active').classList.contains('hidden')) { l.className = 'done'; l.textContent = 'Location found'; }
  }
  window.closeSOSActive = () => { $('sos-active').classList.add('hidden'); clearTimeout(sosLocTimer); };
  window.shareFromSOS = () => {
    closeSOSActive(); switchTab('home');
    const c = $('share-card');
    if (c && !c.classList.contains('hidden')) c.scrollIntoView({ behavior: 'smooth' }); else fetchLocation();
  };

  /* Safety timer: circular progress ring driven by the existing countdown */
  function ring() {
    const a = $('timer-ring-arc'); if (!a) return;
    let t = 0; try { t = timerSecondsLeft; } catch (e) {}
    const total = (window._timerTotalSeconds || parseInt($('timer-duration').value) || 1), C = 2 * Math.PI * 54;
    a.style.strokeDasharray = C; a.style.strokeDashoffset = C * (1 - Math.max(0, Math.min(1, t / total)));
    a.classList.toggle('urgent', t <= 10);
  }
  const origTimer = window.updateTimerDisplay;
  if (origTimer) window.updateTimerDisplay = function () { const r = origTimer.apply(this, arguments); ring(); return r; };

  /* Fake call: Answer now opens a realistic in-call screen with a running timer */
  let callTimer = null;
  window.answerFakeCall = function () {
    try { stopRingtone(); } catch (e) {}
    const o = $('fake-call-overlay'), net = o.querySelector('.call-network'); let s = 0;
    o.classList.add('in-call'); o.querySelector('.call-label').textContent = 'In call'; net.textContent = '00:00';
    clearInterval(callTimer);
    callTimer = setInterval(() => { s++; net.textContent = String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0'); }, 1000);
  };
  const origEnd = window.endFakeCall;
  window.endFakeCall = function (silent) {
    clearInterval(callTimer); callTimer = null;
    const o = $('fake-call-overlay');
    o.classList.remove('in-call'); o.querySelector('.call-label').textContent = 'Incoming call'; o.querySelector('.call-network').textContent = 'Mobile · India';
    origEnd(silent);
  };

  /* Incident log as a timeline (escaped text, no emoji) */
  window.renderIncidents = function () {
    const list = getIncidents(), el = $('incident-list'); if (!el) return;
    if (!list.length) { el.innerHTML = `<div class="empty">${I(P.clip)}<h4>No incidents yet</h4><p>Every SOS is saved here with the time and place, ready for a police report.</p></div>`; return; }
    el.innerHTML = '<ol class="timeline">' + list.map((inc, i) => `
      <li class="tl-item">
        <div class="tl-head"><strong>Incident ${list.length - i}</strong><span>${esc(inc.date)} · ${esc(inc.time)}</span></div>
        ${inc.mapsLink ? `<a class="tl-loc" href="${esc(inc.mapsLink)}" target="_blank" rel="noopener">${esc(inc.lat)}, ${esc(inc.lng)}</a>` : '<span class="tl-note">Location unavailable</span>'}
        <span class="tl-note">${esc(inc.notes)}</span>
      </li>`).join('') + '</ol>';
  };


  /* ── Phase 4 ── */
  /* No emoji in popups or translator messages (script.js still sends them; we clean them here) */
  const EMOJI = /[\u2300-\u23FF\u25A0-\u25FF\u2600-\u27BF\u2B00-\u2BFF\u{1F000}-\u{1FAFF}\uFE0F\u200D]/gu;
  const clean = m => typeof m === 'string' ? m.replace(EMOJI, '').replace(/\s{2,}/g, ' ').trim() : m;
  const origStatus = window.showStatus;
  window.showStatus = function (m) {
    /* script.js greets on EVERY launch with "Add emergency contacts first"; that is only true while there are none */
    if (typeof m === 'string' && m.indexOf('Welcome to SafeHer') === 0 && getContacts().length) return;
    const a = Array.from(arguments); a[0] = clean(m); return origStatus.apply(this, a);
  };
  const origState = window.setTranslatorState;
  if (origState) window.setTranslatorState = function (st, m) { return origState.call(this, st, clean(m)); };

  /* Mic button keeps its SVG icon (script.js used to swap in emoji) */
  const MIC = I('<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/>');
  const STOP = I('<rect x="6.5" y="6.5" width="11" height="11" rx="2.5"/>');
  window.setListenButton = function (on) {
    const b = $('translator-listen-btn'); if (!b) return;
    b.classList.toggle('listening', !!on);
    b.querySelector('.listen-label').textContent = on ? 'Tap to stop' : 'Tap to start listening';
    b.querySelector('.listen-icon').innerHTML = on ? STOP : MIC;
  };

  /* Swap "They speak" and "I read in" (the two lists use different code formats, so map through LANGUAGES) */
  window.swapLanguages = function () {
    const s = $('src-lang'), t = $('tgt-lang');
    if (!s || !t || !s.options.length) return;
    const from = LANGUAGES.find(L => L.code === s.value), to = LANGUAGES.find(L => L.short === t.value);
    if (!from || !to) return;
    t.value = from.short; s.value = to.code;
    s.dispatchEvent(new Event('change'));
  };


  /* ── Phase 5: settings, themes, first-run setup, installable app ── */
  const LS = {
    get: (k, d) => { try { const v = localStorage.getItem(k); return v === null ? d : v; } catch (e) { return d; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} }
  };

  const mq = window.matchMedia ? matchMedia('(prefers-color-scheme: light)') : null;
  function applyTheme() {
    const p = LS.get('safeher_theme', 'dark'), r = p === 'auto' ? (mq && mq.matches ? 'light' : 'dark') : p;
    document.documentElement.setAttribute('data-theme', r);
    const m = document.querySelector('meta[name="theme-color"]'); if (m) m.content = r === 'light' ? '#F6F4FF' : '#120E24';
  }
  if (mq && mq.addEventListener) mq.addEventListener('change', applyTheme);

  /* Settings sheet */
  let sh = null;
  const SEG = (k, cur, o) => '<div class="mode-switch seg">' + o.map(([v, l]) =>
    `<button class="mode-switch-btn${String(cur) === v ? ' active' : ''}" onclick="setPref('${k}','${v}')"><span class="mode-label">${l}</span></button>`).join('') + '</div>';
  function drawSettings() {
    sh.innerHTML = `<div class="sheet-backdrop" onclick="closeSettings()"></div>
      <div class="sheet" role="dialog" aria-modal="true" aria-label="Settings">
        <div class="sheet-head"><h2>Settings</h2><button class="contact-action-btn" onclick="closeSettings()" aria-label="Close settings">${I('<path d="M6 6l12 12M18 6 6 18"/>')}</button></div>
        <h3 class="sheet-h">Appearance</h3>${SEG('safeher_theme', LS.get('safeher_theme', 'dark'), [['auto', 'Auto'], ['dark', 'Dark'], ['light', 'Light']])}
        <h3 class="sheet-h">SOS and setup</h3><p class="muted-text small">SOS always starts after a 3-second countdown.</p>
        <div class="sheet-row"><span>Vibration</span><label class="toggle-switch"><input type="checkbox" ${LS.get('safeher_vibrate', '1') !== '0' ? 'checked' : ''} onchange="setPref('safeher_vibrate',this.checked?'1':'0')"><span class="toggle-slider"></span></label></div>
        <button class="btn-secondary" onclick="closeSettings();requestSOS(true)">Practice SOS</button>
        <button class="btn-secondary" onclick="closeSettings();openOnboarding()">Run setup again</button>
        <p class="muted-text small">Contacts, incidents and settings are stored on this phone only.</p>
        <button class="btn-danger" onclick="wipeData()">Delete all my data</button>
      </div>`;
  }
  window.openSettings = function () { if (sh) return; sh = document.createElement('div'); document.body.appendChild(sh); drawSettings(); };
  window.closeSettings = function () { if (sh) { sh.remove(); sh = null; } };
  window.setPref = function (k, v) { LS.set(k, v); if (k === 'safeher_theme') applyTheme(); if (sh) drawSettings(); };
  /* The app's own confirmation sheet (the browser's confirm() box cannot be themed and reads "<site> says"). Resolves true only on the destructive button; Cancel is focused first. */
  let cfOpen = null;
  function askConfirm(o) {
    if (cfOpen) return cfOpen;
    const prev = document.activeElement, host = document.createElement('div');
    host.innerHTML = '<div class="sheet-backdrop" data-cf="no"></div><div class="sheet cf-sheet" role="alertdialog" aria-modal="true" aria-labelledby="cf-t" aria-describedby="cf-d"><h2 id="cf-t" class="cf-title">' + esc(o.title) + '</h2><p id="cf-d">' + esc(o.body) + '</p><button type="button" class="cf-go" data-cf="yes">' + esc(o.yes || 'Delete') + '</button><button type="button" class="cf-no" data-cf="no">' + esc(o.no || 'Cancel') + '</button></div>';
    let done; cfOpen = new Promise(r => { done = r; });
    const key = e => { if (e.key === 'Escape') { e.stopImmediatePropagation(); e.preventDefault(); close(false); } };   /* Tab wrapping and focus-in come from the app's modal trap (aria-modal) */
    function close(ok) { document.removeEventListener('keydown', key, true); host.remove(); cfOpen = null; try { prev && prev.focus && prev.focus(); } catch (e) {} done(ok); }
    host.addEventListener('click', e => { const t = e.target.closest('[data-cf]'); if (t) close(t.dataset.cf === 'yes'); });
    document.addEventListener('keydown', key, true); document.body.appendChild(host); host.querySelector('.cf-no').focus();
    return cfOpen;
  }
  window.askConfirm = askConfirm;
  window.wipeData = function () {
    askConfirm({ title: 'Delete all your data?', body: 'This erases your contacts, incident log, saved evidence, Telegram link and settings from this phone. It cannot be undone.', yes: 'Delete everything', no: 'Keep my data' }).then(async ok => {
      if (!ok) return;
      try { if (window.SafeHerSOS && SafeHerSOS.isActive()) SafeHerSOS.stop(); } catch (e) {}
      try { if (typeof cancelSafetyTimer === 'function' && window.isSafetyTimerActive && window.isSafetyTimerActive()) cancelSafetyTimer(); } catch (e) {}
      try { if (typeof stopLiveTracker === 'function' && window.isLiveTrackerActive && window.isLiveTrackerActive()) stopLiveTracker(); } catch (e) {}
      try { if (typeof cancelFakeCall === 'function') cancelFakeCall(true); } catch (e) {}
      try { if (typeof stopAudioRecording === 'function') stopAudioRecording(); } catch (e) {}
      try { Object.keys(localStorage).filter(k => k.indexOf('safeher_') === 0).forEach(k => localStorage.removeItem(k)); } catch (e) {}
      try { if (window.SafeHerEvidence && typeof SafeHerEvidence.clearAll === 'function') await SafeHerEvidence.clearAll(); } catch (e) {}
      try { if ('caches' in window) await caches.delete('safeher-vosk-v1'); } catch (e) {}
      location.reload();
    });
  };
  /* script.js still calls confirm() inside these two: ask with the sheet first, then run the original untouched with confirm answered "yes" for that one call. */
  const withYes = (fn, args) => { const c = window.confirm; window.confirm = () => true; try { return fn.apply(null, args); } finally { window.confirm = c; } };
  const origClear = window.clearIncidents, origDel = window.deleteRecording;
  if (typeof origClear === 'function') window.clearIncidents = function () {
    askConfirm({ title: 'Clear the incident log?', body: 'Every saved incident will be deleted from this phone. This cannot be undone.', yes: 'Clear log', no: 'Keep it' }).then(ok => { if (ok) withYes(origClear, []); });
  };
  if (typeof origDel === 'function') window.deleteRecording = function () {
    const args = arguments;
    askConfirm({ title: 'Delete this recording?', body: 'The audio will be removed from this phone. This cannot be undone.', yes: 'Delete', no: 'Keep it' }).then(ok => { if (ok) withYes(origDel, args); });
  };
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeSettings(); });

  /* First-run setup, 4 steps: contact -> Telegram -> permissions -> practice. Every step has Next + Skip (Skip saves nothing). */
  let ob = null, obStep = 0, obContact = null, tgLink = null;
  const OB = [
    { t: 'Add someone you trust', p: 'They are the first person SafeHer calls when you press SOS.',
      body: '<input id="ob-name" class="input-field" placeholder="Name, like Mom" autocomplete="name" aria-label="Contact name"><input id="ob-phone" class="input-field" type="tel" inputmode="tel" placeholder="Phone number" autocomplete="tel" aria-label="Phone number"><p class="field-error" id="ob-error" role="alert"></p>' },
    { id: 'tg', t: 'Add their Telegram',
      p: () => obContact ? 'Connect ' + esc(obContact.name) + ' on @safeheralert_bot via 6-digit code or invite link.' : 'Connect on @safeheralert_bot via 6-digit code or invite link.',
      body: '<div class="tg-box"><div id="ob-tg-status"></div><div id="ob-tg-pin-box" class="tg-pin-box"><div class="tg-pin-head"><span>Have a 6-digit code from @safeheralert_bot?</span><a href="https://t.me/safeheralert_bot" target="_blank" rel="noopener">Open bot ↗</a></div><div class="tg-pin-row"><input type="text" id="ob-tg-pin" class="input-field input-mono" inputmode="numeric" maxlength="8" placeholder="6-digit code" autocomplete="one-time-code" aria-label="6-digit Telegram code"><button type="button" class="tg-pin-btn" data-tg="pin">Connect</button></div></div>' + tgTokenUI('ob-tg') + '<div id="ob-tg-link" class="hidden"><button type="button" class="btn-primary" id="ob-tg-primary" data-tg="primary"></button><div class="tg-actions"><button type="button" class="btn-secondary" data-tg="app">Open Telegram</button><button type="button" class="btn-secondary" data-tg="check">Check now</button></div><details class="tg-more" id="ob-tg-more"><summary>Other ways to send</summary><div class="tg-actions"><button type="button" class="btn-secondary" data-tg="copy">Copy link</button><button type="button" class="btn-secondary hidden" id="ob-tg-share" data-tg="share">Share</button></div><p class="muted-text small">Tip: On Telegram Web, you can also copy this link and paste it straight into @safeheralert_bot chat.</p><div id="ob-tg-note"></div></details></div><button type="button" class="btn-secondary hidden" id="ob-tg-replace" data-tg="replace">Replace</button></div>' },
    { t: 'Allow what SOS needs', p: 'Your phone will ask for permission. SafeHer only uses these when you ask it to.',
      body: '<button class="btn-secondary" id="ob-loc" onclick="obAllow(\'loc\')">Allow location</button><p class="muted-text small">Lets your contacts see where you are.</p><button class="btn-secondary" id="ob-mic" onclick="obAllow(\'mic\')">Allow microphone</button><p class="muted-text small">For audio evidence and the translator.</p><button class="btn-secondary" id="ob-camera" onclick="obAllow(\'camera\')">Allow camera</button><p class="muted-text small">SOS takes photos with your camera as evidence.</p><button class="btn-secondary" id="ob-notifications" onclick="obAllow(\'notifications\')">Allow notifications</button><p class="muted-text small">Shows important SOS and safety updates.</p>' },
    { t: 'Practice once', p: 'SafeHer runs the SOS steps and sends your Telegram contact a short practice message, with no location and no emergency alert.',
      body: '<button class="btn-primary" onclick="requestSOS(true)">Practice SOS</button><p class="muted-text small">You can always cancel during the countdown.</p><p class="muted-text small" id="ob-practice-result" role="status"></p>' }
  ];

  /* Telegram link step. The invite lives in SafeHerTG (safeher_tg_pending) and its background watch finishes the link, so leaving the
     step, Next, Skip, a reload or closing setup never cancels it; only the fast 3 s check stops. Events: safeher:tg-linked / safeher:tg-status. */
  const TG_ERR = {
    offline: 'You are offline. Connect to the internet, then try again.',
    'not-configured': 'Telegram is not set up yet. Follow the steps below to connect your bot.',
    origin: 'This web address is not allowed: open SafeHer from its own Vercel link.',
    'bad-token': 'That token was not accepted. Copy it again from @BotFather and paste it again.',
    'direct-pin-unsupported': '6-digit codes only work with the SafeHer server bot (@safeheralert_bot). Remove your custom token or use the invite link below.',
    conflict: 'Another program is using this Telegram bot: stop it, then try again.',
    'no-api': 'Telegram is not set up yet. Follow the steps below to connect your bot.',
    'rate-limited': 'Telegram is busy: wait a minute, then try again.',
    timeout: 'Telegram took too long to answer: try again in a moment.',
    unreachable: 'Telegram could not be reached. Check your connection, then try again.',
    'telegram-error': 'Telegram sent an answer SafeHer could not read. Try again in a moment.',
    storage: 'This browser would not save the token. Turn off private browsing, then try again.'
  };
  const tgErr = e => e && e.noApi ? TG_ERR['no-api'] : (e && Object.prototype.hasOwnProperty.call(TG_ERR, e.code) && TG_ERR[e.code]) || 'Telegram could not be reached. Try again in a moment.';
  const tgNeedsToken = e => !!e && (!!e.noApi || ['not-configured', 'bad-token', 'origin'].indexOf(e.code) !== -1);   /* no token saved and the Vercel route does not work */
  const TOK_FIND = /\d{3,}:[A-Za-z0-9_-]{20,}/, TG_TEST_TEXT = 'SafeHer test message. Your Telegram link works. Nothing is wrong.';
  function tgTokenUI(p) {   /* guided bot setup: 3 plain steps, Open @BotFather, one Paste button (setup step 2 and the contact sheet); the Share Location card has the same markup in index.html */
    return '<div id="' + p + '-token" class="tg-token hidden"><p class="tg-lead">First, a one-time setup (about 2 minutes). Telegram sends your alerts through a free bot that only you control.</p>'
      + '<ol class="tg-steps"><li><span>Open BotFather, the bot that makes bots.</span></li><li><span>Send <b>/newbot</b>. Pick a name, then a username that ends in <b>bot</b>.</span></li><li><span>Copy the token it sends back: a long code with a colon in it.</span></li></ol>'
      + '<a class="btn-secondary tg-open" href="https://t.me/BotFather" target="_blank" rel="noopener">Open @BotFather</a>'
      + '<button type="button" class="btn-primary" data-tg="tpaste">Paste token and connect</button>'
      + '<details class="tg-more"><summary>Paste it by hand instead</summary><div class="sms-key-row"><input type="password" id="' + p + '-token-in" class="input-field input-mono" placeholder="Paste bot token" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Telegram bot token"><button type="button" class="btn-save-key" data-tg="tsave">Save</button></div></details>'
      + '<div id="' + p + '-token-msg"></div><p class="callout">The token stays in this browser only. You can reset it anytime in @BotFather.</p></div>';
  }
  /* Save a token typed or pasted into a guide (prefix p = ob-tg | ct-tg). A whole BotFather message is fine: the token is picked out of it. done() runs once it is saved and Telegram answered. */
  function tgTokenGo(p, raw, btn, done) {
    const msg = $(p + '-token-msg'), inp = $(p + '-token-in'); if (!msg || !btn || btn.disabled) return;
    const m = String(raw || '').match(TOK_FIND), label = btn.textContent;
    btn.disabled = true; btn.textContent = 'Checking…'; setState(msg, 'loading', 'Checking the token…');
    SafeHerTG.setToken(m ? m[0] : String(raw || '')).then(r => {
      if (inp) inp.value = ''; if (tgsInit) tgsRefresh();
      msg.replaceChildren(); done(r);
    }, e => { if (msg.isConnected) setState(msg, 'error', tgErr(e)); }).then(() => { if (btn.isConnected) { btn.disabled = false; btn.textContent = label; } });
  }
  function tgPaste(p, btn, done) {   /* one tap: read the clipboard, find the token, connect */
    const msg = $(p + '-token-msg'), hand = () => { const d = $(p + '-token').querySelector('details'), i = $(p + '-token-in'); if (d) d.open = true; if (i) i.focus(); };
    if (!navigator.clipboard || !navigator.clipboard.readText) { setState(msg, 'error', 'This browser would not let SafeHer read the clipboard. Paste the token by hand below.'); return hand(); }
    navigator.clipboard.readText().then(t => {
      if (!TOK_FIND.test(t || '')) return setState(msg, 'error', 'No bot token on your clipboard yet. In BotFather, tap the token to copy it, then come back and tap this again.');
      tgTokenGo(p, t, btn, done);
    }, () => { setState(msg, 'error', 'Could not read the clipboard. Paste the token by hand below.'); hand(); });
  }
  const obTokenDone = () => { if (!tgStepOn()) return; $('ob-tg-token').classList.add('hidden'); tgBegin(false); };   /* then the same Start flow */
  const tgLeave = () => { tgLink = null; if (window.SafeHerTG) SafeHerTG.setFast(false); };   /* leaving the step or closing setup only ends the fast check */
  const tgContact = () => obContact || getPrimaryContact();
  const tgStepOn = () => !!ob && OB[obStep].id === 'tg' && !!$('ob-tg-status');
  const tgNum = c => { let n = String((c && c.phone) || '').replace(/\D/g, ''); if (n.length === 10) n = '91' + n; return n; };
  const tgInvite = url => 'Please open this link and tap START so SafeHer can reach you in an emergency. A reply may take a moment.' + '\n' + url;
  const tgWait = name => name ? 'Waiting for ' + name + ' to tap Start. You can continue; SafeHer finishes linking in the background.' : 'Waiting for them to tap Start. You can continue; SafeHer finishes linking in the background.';
  function tgView(v) { $('ob-tg-link').classList.toggle('hidden', v !== 'invite'); $('ob-tg-replace').classList.toggle('hidden', v !== 'linked'); const pb = $('ob-tg-pin-box'); if (pb) pb.classList.toggle('hidden', v === 'linked'); }   /* none | invite | linked */
  function tgReady(mine) {
    const c = tgContact();
    mine.mode = c && tgNum(c).length >= 7 ? 'wa' : navigator.share ? 'share' : 'copy';
    $('ob-tg-primary').textContent = mine.mode === 'wa' ? 'Send invite on WhatsApp' : mine.mode === 'share' ? 'Share invite' : 'Copy link';
    $('ob-tg-share').classList.toggle('hidden', !navigator.share || mine.mode === 'share');
    $('ob-tg-more').classList.toggle('hidden', mine.mode === 'copy');
    mine.err = null; setState($('ob-tg-status'), 'loading', tgWait(mine.name)); tgView('invite');
  }
  function tgFail(mine, e) {
    if (tgLink !== mine || !tgStepOn()) return;
    const text = tgErr(e);
    const quiet = !mine.u && (e.noApi || e.code === 'not-configured');   /* first-time setup is not an error: the guide below says it */
    if (quiet) $('ob-tg-status').replaceChildren();
    else if (mine.err !== text || !$('ob-tg-status').querySelector('[data-state="error"]')) setState($('ob-tg-status'), 'error', text, () => mine.u ? SafeHerTG.check() : tgBegin(false));
    mine.err = text; tgView(mine.u ? 'invite' : 'none');
    const tk = $('ob-tg-token'), was = tk.classList.contains('hidden'), want = !mine.u && tgNeedsToken(e);
    tk.classList.toggle('hidden', !want); if (want && was && !quiet) tk.scrollIntoView({ block: 'nearest' });   /* no token and no working Vercel route: paste the token first */
  }
  function tgBegin(fresh) {
    const c = tgContact(), cid = c ? c.id : null, mine = tgLink = { u: null, name: c ? c.name : '', mode: '', err: null, fresh: !!fresh, linkedDone: false };
    setState($('ob-tg-status'), 'loading', 'Preparing your invite…'); tgView('none');
    SafeHerTG.startLink({ contactId: cid, name: mine.name, keep: !fresh }).then(u => {
      if (tgLink !== mine || !tgStepOn() || mine.linkedDone) return;
      if (!mine.fresh && SafeHerTG.linkFor(cid)) { SafeHerTG.cancel(cid); return; }
      mine.u = u; tgReady(mine); SafeHerTG.setFast(true);
    }, e => tgFail(mine, e));
  }
  function tgInit() {
    const c = tgContact(), p = SafeHerTG.getPending(c ? c.id : null), rec = SafeHerTG.getRecipients(), mine = c ? SafeHerTG.linkFor(c.id) : rec[0];
    if (p) tgBegin(false);   /* same contact: show the invite that is already out */
    else if (mine) { setState($('ob-tg-status'), 'ok', 'Linked: ' + (mine.name || 'Trusted contact')); tgView('linked'); }   /* this contact is already linked */
    else tgBegin(false);
  }
  window.addEventListener('safeher:tg-linked', e => {
    const d = e.detail || {}, name = d.name || 'Trusted contact';
    const tc = tgContact(), tid = tc ? tc.id : null;
    const same = (d.contactId == null && tid == null) || (d.contactId != null && tid != null && String(d.contactId) === String(tid));
    if (tgStepOn() && same) { if (tgLink) tgLink.linkedDone = true; tgLink = null; SafeHerTG.setFast(false); setState($('ob-tg-status'), 'ok', 'Linked: ' + name); tgView('linked'); }
    showStatus('Linked: ' + name + ' on Telegram', 'success');
  });
  window.addEventListener('safeher:tg-status', e => {
    const d = e.detail || {}, m = tgLink; if (!m || !m.u || !tgStepOn()) return;
    if (d.state === 'error') tgFail(m, d); else if (m.err) tgReady(m);
  });
  function tgCopy(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(text);
    return new Promise((ok, no) => { const t = document.createElement('textarea'); t.value = text; t.className = 'tg-copy-ta'; document.body.appendChild(t); t.select(); let r = false; try { r = document.execCommand('copy'); } catch (e) {} t.remove(); r ? ok() : no(); });
  }
  function tgClick(e) {
    const b = e.target.closest('[data-tg]'); if (!b) return;
    const k = b.dataset.tg, mine = tgLink, note = $('ob-tg-note');
    if (k === 'tsave') return tgTokenGo('ob-tg', ($('ob-tg-token-in') || {}).value, b, obTokenDone);
    if (k === 'tpaste') return tgPaste('ob-tg', b, obTokenDone);
    if (k === 'replace') return tgBegin(true);
    if (k === 'pin') {
      const inp = $('ob-tg-pin'), val = inp ? inp.value.replace(/\D/g, '') : '';
      if (val.length !== 6) { setState($('ob-tg-status'), 'error', 'Enter the 6-digit code that @safeheralert_bot sent you in Telegram.'); if (inp) inp.focus(); return; }
      b.disabled = true; b.textContent = 'Linking…'; setState($('ob-tg-status'), 'loading', 'Verifying code…');
      const tc = tgContact();
      SafeHerTG.claimPin(val, tc ? tc.id : null, tc ? tc.name : '').then(r => {
        if (b.isConnected) { b.disabled = false; b.textContent = 'Connect'; }
        if (!r.linked && tgStepOn()) setState($('ob-tg-status'), 'error', 'Code not found or expired. Send /connect to @safeheralert_bot for a fresh 6-digit code.');
        else if (inp) inp.value = '';
      }, e => { if (b.isConnected) { b.disabled = false; b.textContent = 'Connect'; } if (tgStepOn()) setState($('ob-tg-status'), 'error', tgErr(e)); });
      return;
    }
    if (!mine || !mine.u) return;
    const u = mine.u, share = () => navigator.share({ text: tgInvite(u.webUrl) }).catch(err => { if (!err || err.name !== 'AbortError') setState(note, 'error', 'Could not open sharing. Use Copy link instead.'); });
    const copy = lab => tgCopy(u.webUrl).then(() => { b.textContent = 'Link copied'; setTimeout(() => { if (b.isConnected) b.textContent = lab; }, 2000); }, () => setState(note, 'error', 'Could not copy. Press and hold the link to copy it.'));
    if (k === 'check') { b.disabled = true; b.textContent = 'Checking…'; SafeHerTG.check().then(() => { if (b.isConnected) { b.disabled = false; b.textContent = 'Check now'; } }); }
    else if (k === 'app') { window.open(u.webUrl, '_blank', 'noopener'); }
    else if (k === 'primary') { if (mine.mode === 'wa') window.open('https://wa.me/' + tgNum(tgContact()) + '?text=' + encodeURIComponent(tgInvite(u.webUrl)), '_blank'); else if (mine.mode === 'share') share(); else copy('Copy link'); }
    else if (k === 'copy') copy('Copy link');
    else if (k === 'share') share();
  }
  /* Contacts tab: per-contact Telegram. Each card shows Linked / Waiting for Start / Not linked and one button; the button opens a sheet that runs
     the same invite flow as the setup step (own ids ct-tg-*). Several invites can be out at once: SafeHerTG's single watch loop finishes each one
     in the background (also with the sheet closed) and saves it by contactId. */
  let cts = null;
  function tgRow(c) {
    if (!window.SafeHerTG) return '';
    const on = !!SafeHerTG.linkFor(c.id), wait = !on && !!SafeHerTG.getPending(c.id);
    const cidArg = JSON.stringify(c.id).replace(/"/g, '&quot;');
    return `<div class="contact-tg"><span class="tg-state${on ? ' on' : wait ? ' wait' : ''}"><span class="tg-name">Telegram</span><span>${on ? 'Linked' : wait ? 'Waiting for Start' : 'Not linked'}</span></span>
      <button type="button" class="tg-btn" data-cid="${esc(c.id)}" onclick="contactTelegram(${cidArg}${on ? ',true' : ''})" aria-label="${on ? 'Replace Telegram for ' : 'Add Telegram for '}${esc(c.name)}">${on ? 'Replace' : 'Add Telegram'}</button></div>`;
  }
  function ctClose() {
    const m = cts; if (!m) return; cts = null; m.el.remove();
    if (window.SafeHerTG) SafeHerTG.setFast(false);   /* only the fast 3 s check ends; the invite stays and the background watch carries on */
    renderContacts(); tgsDraw();
    const back = document.querySelector('.tg-btn[data-cid="' + m.c.id + '"]'); if (back) back.focus();   /* the redraw removed the button that opened the sheet, so the focus trap cannot return to it */
  }
  const ctView = v => { $('ct-tg-link').classList.toggle('hidden', v !== 'invite'); const pb = $('ct-tg-pin-box'); if (pb) pb.classList.toggle('hidden', v === 'done'); };   /* none | invite | done */
  function ctReady(m) {
    m.mode = tgNum(m.c).length >= 7 ? 'wa' : navigator.share ? 'share' : 'copy';
    $('ct-tg-primary').textContent = m.mode === 'wa' ? 'Send invite on WhatsApp' : m.mode === 'share' ? 'Share invite' : 'Copy link';
    $('ct-tg-share').classList.toggle('hidden', !navigator.share || m.mode === 'share');
    $('ct-tg-more').classList.toggle('hidden', m.mode === 'copy');
    m.err = null; setState($('ct-tg-status'), 'loading', tgWait(m.c.me ? 'you' : m.c.name)); ctView('invite');
  }
  function ctFail(m, e) {
    if (cts !== m) return;
    const text = tgErr(e);
    const quiet = !m.u && (e.noApi || e.code === 'not-configured');   /* first-time setup is not an error: the guide below says it */
    if (quiet) $('ct-tg-status').replaceChildren();
    else if (m.err !== text || !$('ct-tg-status').querySelector('[data-state="error"]')) setState($('ct-tg-status'), 'error', text, () => m.u ? SafeHerTG.check() : ctBegin(m, false));
    m.err = text; ctView(m.u ? 'invite' : 'none');
    const tk = $('ct-tg-token'), was = tk.classList.contains('hidden'), want = !m.u && tgNeedsToken(e);
    tk.classList.toggle('hidden', !want); if (want && was && !quiet) tk.scrollIntoView({ block: 'nearest' });   /* no token and no working Vercel route: set up the bot right here */
  }
  const ctTokenDone = () => { const m = cts; if (!m) return; $('ct-tg-token').classList.add('hidden'); ctBegin(m, false); };
  function ctTest(m, b) {   /* one real message to this contact, clearly a test */
    const out = $('ct-tg-test-msg'), rec = SafeHerTG.linkFor(m.c.id); if (b.disabled) return;
    if (!rec) return setState(out, 'error', 'Not linked yet.');
    b.disabled = true; setState(out, 'loading', 'Sending…');
    SafeHerTG.send(TG_TEST_TEXT, [rec.chatId]).then(x => {
      if (!b.isConnected) return; b.disabled = false;
      if (x.sent) setState(out, 'ok', m.c.me ? 'Test message sent. Check Telegram.' : 'Test message sent to ' + m.c.name + '.'); else setState(out, 'error', tgErr({ code: x.error }));
    });
  }
  function ctBegin(m, fresh) {
    m.u = null; m.err = null; m.fresh = !!fresh; m.linkedDone = false;
    setState($('ct-tg-status'), 'loading', 'Preparing your invite…'); ctView('none');
    SafeHerTG.startLink({ contactId: m.c.id, name: m.c.name, keep: !fresh }).then(u => {
      if (cts !== m || m.linkedDone) return;
      if (!m.fresh && SafeHerTG.linkFor(m.c.id)) { SafeHerTG.cancel(m.c.id); return; }
      m.u = u; ctReady(m); SafeHerTG.setFast(true); renderContacts();   /* the card now reads Waiting for Start */
      if (m.auto) { m.auto = false; window.open(u.webUrl, '_blank', 'noopener'); }
    }, e => ctFail(m, e));
  }
  window.contactTelegram = function (id, fresh, who, auto) {   /* who = {id:null,name:'Me',me:true} links this phone (Share Location); auto opens Telegram once the invite is ready */
    if (!window.SafeHerTG || ob) return;
    const c = who || getContacts().find(x => String(x.id) === String(id)); if (!c) return;
    ctClose();
    const el = document.createElement('div'); el.className = 'ob'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', c.me ? 'Link your Telegram' : 'Add their Telegram');
    el.innerHTML = `<div class="ob-card"><h2 class="ob-title">${c.me ? 'Link your Telegram' : 'Add their Telegram'}</h2><p class="ob-sub">${c.me ? 'Enter the 6-digit code from @safeheralert_bot, or open the invite link below.' : 'Connect ' + esc(c.name) + ' with a 6-digit code from @safeheralert_bot or send them this invite link.'}</p>
      <div class="ob-body"><div class="tg-box"><div id="ct-tg-status"></div><div id="ct-tg-pin-box" class="tg-pin-box"><div class="tg-pin-head"><span>Have a 6-digit code from @safeheralert_bot?</span><a href="https://t.me/safeheralert_bot" target="_blank" rel="noopener">Open bot ↗</a></div><div class="tg-pin-row"><input type="text" id="ct-tg-pin" class="input-field input-mono" inputmode="numeric" maxlength="8" placeholder="6-digit code" autocomplete="one-time-code" aria-label="6-digit Telegram code"><button type="button" class="tg-pin-btn" data-tg="pin">Connect</button></div></div>${tgTokenUI('ct-tg')}<div id="ct-tg-done" class="hidden"><button type="button" class="btn-secondary" id="ct-tg-test" data-tg="test">Send a test message</button><div id="ct-tg-test-msg"></div></div><div id="ct-tg-link" class="hidden"><button type="button" class="btn-primary" id="ct-tg-primary" data-tg="primary"></button><div class="tg-actions"><button type="button" class="btn-secondary" data-tg="app">Open Telegram</button><button type="button" class="btn-secondary" data-tg="check">Check now</button></div><details class="tg-more" id="ct-tg-more"><summary>Other ways to send</summary><div class="tg-actions"><button type="button" class="btn-secondary" data-tg="copy">Copy link</button><button type="button" class="btn-secondary hidden" id="ct-tg-share" data-tg="share">Share</button></div><p class="muted-text small">Tip: On Telegram Web, you can also copy this link and paste it straight into @safeheralert_bot chat.</p><div id="ct-tg-note"></div></details></div></div></div>
      <div class="ob-actions"><button type="button" class="btn-secondary" data-ct="close">Close</button></div></div>`;
    el.addEventListener('click', ctClick); document.body.appendChild(el);
    ctBegin(cts = { el, c, u: null, mode: '', err: null, auto: !!auto }, !!fresh && !SafeHerTG.getPending(c.id));   /* Replace with a replacement already out reuses it: a new code would kill the link that was just sent */
  };
  function ctClick(e) {
    const m = cts, b = e.target.closest('[data-tg],[data-ct]'); if (!m || !b) return;
    if (b.dataset.ct === 'close') return ctClose();
    const k0 = b.dataset.tg;
    if (k0 === 'tsave') return tgTokenGo('ct-tg', ($('ct-tg-token-in') || {}).value, b, ctTokenDone);
    if (k0 === 'tpaste') return tgPaste('ct-tg', b, ctTokenDone);
    if (k0 === 'test') return ctTest(m, b);
    if (k0 === 'pin') {
      const inp = $('ct-tg-pin'), val = inp ? inp.value.replace(/\D/g, '') : '';
      if (val.length !== 6) { setState($('ct-tg-status'), 'error', 'Enter the 6-digit code that @safeheralert_bot sent you in Telegram.'); if (inp) inp.focus(); return; }
      b.disabled = true; b.textContent = 'Linking…'; setState($('ct-tg-status'), 'loading', 'Verifying code…');
      SafeHerTG.claimPin(val, m.c.id, m.c.name).then(r => {
        if (b.isConnected) { b.disabled = false; b.textContent = 'Connect'; }
        if (!r.linked && cts === m) setState($('ct-tg-status'), 'error', 'Code not found or expired. Send /connect to @safeheralert_bot for a fresh 6-digit code.');
        else if (inp) inp.value = '';
      }, e => { if (b.isConnected) { b.disabled = false; b.textContent = 'Connect'; } if (cts === m) setState($('ct-tg-status'), 'error', tgErr(e)); });
      return;
    }
    if (!m.u) return;
    const k = b.dataset.tg, u = m.u, note = $('ct-tg-note');
    const share = () => navigator.share({ text: tgInvite(u.webUrl) }).catch(err => { if (!err || err.name !== 'AbortError') setState(note, 'error', 'Could not open sharing. Use Copy link instead.'); });
    const copy = lab => tgCopy(u.webUrl).then(() => { b.textContent = 'Link copied'; setTimeout(() => { if (b.isConnected) b.textContent = lab; }, 2000); }, () => setState(note, 'error', 'Could not copy. Press and hold the link to copy it.'));
    if (k === 'check') { b.disabled = true; b.textContent = 'Checking…'; SafeHerTG.check().then(() => { if (b.isConnected) { b.disabled = false; b.textContent = 'Check now'; } }); }
    else if (k === 'app') { window.open(u.webUrl, '_blank', 'noopener'); }
    else if (k === 'primary') { if (m.mode === 'wa') window.open('https://wa.me/' + tgNum(m.c) + '?text=' + encodeURIComponent(tgInvite(u.webUrl)), '_blank'); else if (m.mode === 'share') share(); else copy('Copy link'); }
    else if (k === 'copy') copy('Copy link');
    else if (k === 'share') share();
  }
  window.addEventListener('safeher:tg-linked', e => {
    const d = e.detail || {}; renderContacts();
    const m = cts;
    const same = m && ((d.contactId == null && m.c.id == null) || (d.contactId != null && m.c.id != null && String(d.contactId) === String(m.c.id)));
    if (!same) return;
    m.linkedDone = true; m.u = null; SafeHerTG.setFast(false); setState($('ct-tg-status'), 'ok', 'Linked: ' + (d.name || 'Trusted contact')); ctView('done');
    $('ct-tg-done').classList.remove('hidden'); const cb = m.el.querySelector('[data-ct="close"]'); if (cb) cb.textContent = 'Done';
  });
  window.addEventListener('safeher:tg-status', e => {
    const d = e.detail || {}, m = cts; if (!m || !m.u) return;
    if (d.state === 'error') ctFail(m, d); else if (m.err) ctReady(m);
  });
  window.addEventListener('safeher:tg-expired', e => {
    const ids = (e.detail && e.detail.contactIds) || []; renderContacts();   /* "Waiting for Start" must not outlive its invite */
    const m = cts; if (m && ids.indexOf(m.c.id) !== -1) ctBegin(m, false);
    const tc = tgContact(); if (tgStepOn() && ids.indexOf(tc ? tc.id : null) !== -1) tgBegin(false);
  });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && cts) ctClose(); });
  /* Share Location > Telegram block (ids tgs-*, markup in index.html). Token paste -> SafeHerTG.setToken; Link on Telegram reuses the Contacts link sheet
     (contactTelegram); Send uses SafeHerTG.send with the WhatsApp text; Test prints SafeHerTG.diagnose(). */
  let tgsGen = 0, tgsInit = 0, tgsMode = 'check', tgsChange = false;
  function tgsShow(m) {
    if (m) tgsMode = m;
    $('tgs-token-box').classList.toggle('hidden', !(tgsMode === 'token' || (tgsMode === 'ready' && tgsChange)));
    $('tgs-main').classList.toggle('hidden', tgsMode !== 'ready');
    $('tgs-remove').classList.toggle('hidden', tgsMode !== 'ready');
    const ch = $('tgs-main') && $('tgs-main').querySelector('[data-tgs="change"]');
    if (ch) ch.classList.toggle('hidden', !SafeHerTG.hasToken());
  }
  function tgsDraw() {
    if (!window.SafeHerTG || !$('tg-share')) return;
    const n = SafeHerTG.getRecipients().map(r => r.name || 'Trusted contact'), cs = getContacts(), sel = $('tgs-who'), keep = sel.value;
    $('tgs-linked').textContent = n.length ? 'Linked: ' + n.join(', ') : 'Nobody linked yet';
    sel.innerHTML = '<option value="me">Me (this phone)</option>' + cs.map(c => '<option value="' + c.id + '">' + esc(c.name) + '</option>').join('');
    if ([].some.call(sel.options, o => o.value === keep)) sel.value = keep;
    $('tgs-who-row').classList.toggle('hidden', !cs.length);
  }
  function tgsRefresh() {
    if (!window.SafeHerTG || !$('tg-share')) return;
    const g = ++tgsGen, st = $('tgs-status');
    setState(st, 'loading', 'Checking Telegram…'); tgsShow('check');
    SafeHerTG.diagnose().then(d => {
      if (g !== tgsGen) return;
      const transient = ['offline', 'timeout', 'unreachable', 'upstream', 'rate-limited'].indexOf(d.error) !== -1;
      if (d.bot && !d.error) { setState(st, 'ok', 'Connected: @' + d.bot); tgsDraw(); tgsShow('ready'); }
      else if (SafeHerTG.hasToken() || (transient && (SafeHerTG.getRecipients().length || /^https?:$/.test(location.protocol)))) {
        setState(st, 'error', tgErr({ code: d.error }), tgsRefresh); tgsDraw(); tgsShow('ready');
      }
      else { st.replaceChildren(); if (d.error === 'offline' || d.error === 'bad-token') setState(st, 'error', tgErr({ code: d.error })); tgsShow('token'); }
    });
  }
  function tgsSave(b) {
    const inp = $('tgs-token'), st = $('tgs-status'); if (b.disabled) return;
    tgsGen++; b.disabled = true; b.textContent = 'Checking…'; setState(st, 'loading', 'Checking the token…');
    SafeHerTG.setToken(inp.value).then(r => {
      inp.value = ''; tgsChange = false; setState(st, 'ok', 'Connected: @' + r.username); tgsDraw(); tgsShow('ready');
    }, e => setState(st, 'error', tgErr(e))).then(() => { b.disabled = false; b.textContent = 'Save'; });
  }
  function tgsPaste() {
    const st = $('tgs-status'), inp = $('tgs-token'), hand = () => { const d = $('tgs-token-box').querySelector('details'); if (d) d.open = true; inp.focus(); };
    if (!navigator.clipboard || !navigator.clipboard.readText) { setState(st, 'error', 'This browser would not let SafeHer read the clipboard. Paste the token by hand below.'); return hand(); }
    navigator.clipboard.readText().then(t => {
      const m = String(t || '').match(TOK_FIND);
      if (!m) return setState(st, 'error', 'No bot token on your clipboard yet. In BotFather, tap the token to copy it, then come back and tap this again.');
      inp.value = m[0]; tgsSave($('tgs-save'));
    }, () => { setState(st, 'error', 'Could not read the clipboard. Paste the token by hand below.'); hand(); });
  }
  function tgsLink() {
    const v = $('tgs-who').value, hide = $('tgs-who-row').classList.contains('hidden');
    const c = v === 'me' || hide ? { id: null, name: 'Me', phone: '', me: true } : getContacts().find(x => String(x.id) === v);
    if (c) window.contactTelegram(c.id, !!SafeHerTG.linkFor(c.id), c.me ? c : null, !!c.me);
  }
  function tgsSend(b) {
    const r = $('tgs-result'); if (b.disabled) return;
    let link = window._currentMapsLink || null; try { if (!link && currentLocation) link = buildMapsLink(currentLocation.lat, currentLocation.lng); } catch (e) {}
    if (!link) return setState(r, 'error', 'Tap Get Location first, then send.');
    if (!SafeHerTG.getRecipients().length) return setState(r, 'error', 'Nobody is linked yet. Tap Link on Telegram first.');
    b.disabled = true; setState(r, 'loading', 'Sending…');
    SafeHerTG.send(buildSOSMessage(link)).then(x => {
      if (x.sent) setState(r, 'ok', 'Sent to ' + x.sent + ' of ' + x.total + (x.failed ? '. The others did not get it: try again.' : ''));
      else setState(r, 'error', tgErr({ code: x.error }));
    }).then(() => { b.disabled = false; });
  }
  function tgsTest(b) {
    const o = $('tgs-diag'); b.disabled = true; o.textContent = 'Testing…';
    SafeHerTG.diagnose().then(d => {
      const mode = d.mode === 'direct' ? 'your token in this app' : d.mode === 'proxy' ? 'SafeHer server bot' : 'not set up';
      const fix = d.error ? tgErr({ code: d.error }) : d.webhook ? (d.mode === 'proxy' ? 'Webhook active — commands and instant linking are ready.' : 'A webhook is set on this bot; SafeHer removes it when you link.') : 'Everything looks fine.';
      o.textContent = 'Mode: ' + mode + '. Bot: ' + (d.bot ? '@' + d.bot : 'unknown') + '. ' + fix;
    }).then(() => { b.disabled = false; });
  }
  function tgsClick(e) {
    const b = e.target.closest('[data-tgs]'); if (!b) return;
    const k = b.dataset.tgs;
    if (k === 'save') tgsSave(b);
    else if (k === 'change') { tgsChange = !tgsChange; tgsShow(); if (tgsChange) { const d = $('tgs-token-box').querySelector('details'); if (d) d.open = true; $('tgs-token').focus(); } }
    else if (k === 'paste') tgsPaste();
    else if (k === 'remove') {
      if (!b.dataset.sure) { b.dataset.sure = '1'; b.textContent = 'Tap again to remove the token'; setTimeout(() => { if (b.isConnected) { delete b.dataset.sure; b.textContent = 'Remove token'; } }, 4000); return; }
      delete b.dataset.sure; b.textContent = 'Remove token'; SafeHerTG.clearToken(); tgsChange = false; tgsRefresh();
    }
    else if (k === 'link') tgsLink();
    else if (k === 'pin') {
      const inp = $('tgs-pin'), r = $('tgs-result'), val = inp ? inp.value.replace(/\D/g, '') : '';
      if (val.length !== 6) { setState(r, 'error', 'Enter the 6-digit code from @safeheralert_bot.'); if (inp) inp.focus(); return; }
      const v = $('tgs-who').value, hide = $('tgs-who-row').classList.contains('hidden');
      const c = v === 'me' || hide ? { id: null, name: 'Me' } : (getContacts().find(x => String(x.id) === v) || { id: null, name: 'Trusted contact' });
      b.disabled = true; b.textContent = 'Linking…'; setState(r, 'loading', 'Verifying code…');
      SafeHerTG.claimPin(val, c.id, c.name).then(res => {
        b.disabled = false; b.textContent = 'Connect';
        if (res.linked) { if (inp) inp.value = ''; setState(r, 'ok', 'Linked: ' + res.name + ' on Telegram!'); tgsDraw(); }
        else setState(r, 'error', 'Code not found or expired. Send /connect to @safeheralert_bot for a fresh code.');
      }, e => { b.disabled = false; b.textContent = 'Connect'; setState(r, 'error', tgErr(e)); });
    }
    else if (k === 'send') tgsSend(b);
    else if (k === 'test') tgsTest(b);
  }
  (function () {
    const sc = $('share-card'); if (!sc || !window.SafeHerTG || !$('tg-share')) return;
    const first = () => { if (!tgsInit && !sc.classList.contains('hidden')) { tgsInit = 1; tgsRefresh(); } };
    sc.addEventListener('click', tgsClick);
    new MutationObserver(first).observe(sc, { attributes: true, attributeFilter: ['class'] });
    const cl = $('contacts-list'); if (cl) new MutationObserver(tgsDraw).observe(cl, { childList: true });
    window.addEventListener('safeher:tg-linked', tgsDraw); window.addEventListener('safeher:tg-expired', tgsDraw);
    window.addEventListener('online', () => { if (tgsInit && !sc.classList.contains('hidden')) tgsRefresh(); });
    first();
  })();
  document.addEventListener('input', e => {   /* a pasted token connects at once; typing never does (a half-typed token would fail) */
    const t = e.target; if (!t || e.inputType !== 'insertFromPaste' || !TOK_FIND.test(t.value || '')) return;
    const sel = t.id === 'ob-tg-token-in' ? '#ob-tg-token [data-tg="tsave"]' : t.id === 'ct-tg-token-in' ? '#ct-tg-token [data-tg="tsave"]' : t.id === 'tgs-token' ? '#tgs-save' : '';
    const b = sel && document.querySelector(sel); if (b && !b.disabled) b.click();
  });
  function syncObPerms() {
    const mark = (id, name) => { const b = $(id); if (b) { b.textContent = name + ' allowed'; b.classList.add('done'); } };
    if (window.Notification && Notification.permission === 'granted') mark('ob-notifications', 'Notifications');
    if (navigator.permissions && navigator.permissions.query) {
      [['geolocation', 'ob-loc', 'Location'], ['microphone', 'ob-mic', 'Microphone'], ['camera', 'ob-camera', 'Camera']].forEach(([perm, id, name]) => {
        navigator.permissions.query({ name: perm }).then(p => { if (p && p.state === 'granted') mark(id, name); }).catch(() => {});
      });
    }
  }
  function drawOB() {
    tgLeave();
    const s = OB[obStep], last = obStep === OB.length - 1;
    ob.innerHTML = `<div class="ob-card" data-s="${s.id}" data-n="${obStep}" style="--ob-p:${(obStep + 1) / OB.length}">
      <div class="ob-dots" aria-hidden="true">${OB.map((_, i) => `<i class="${i <= obStep ? 'on' : ''}"></i>`).join('')}</div>
      <div class="ob-top"><p class="muted-text small">Step ${obStep + 1} of ${OB.length}</p></div>
      <h2 class="ob-title">${s.t}</h2><p class="ob-sub">${typeof s.p === 'function' ? s.p() : s.p}</p>
      <div class="ob-body">${s.body}</div>
      <div class="ob-actions"><button class="btn-primary" onclick="obNext()">${last ? 'Finish' : 'Next'}</button>
      <button class="btn-secondary" onclick="obSkip()">Skip</button></div></div>`;
    const f1 = ob.querySelector('.ob-body input, .ob-body button'); if (f1) f1.focus();
    if (s.id === 'tg') tgInit();
    if (obStep === 2) syncObPerms();
    if (!ob.contains(document.activeElement)) { const nb = ob.querySelector('.ob-actions .btn-primary'); if (nb) nb.focus(); }
  }
  window.openOnboarding = function () {
    if (ob) return; obStep = 0; obContact = null; ob = document.createElement('div'); ob.className = 'ob';
    ob.setAttribute('role', 'dialog'); ob.setAttribute('aria-modal', 'true'); ob.addEventListener('click', tgClick); document.body.appendChild(ob); drawOB();
  };
  window.closeOB = function () { LS.set('safeher_onboarded', '1'); tgLeave(); if (ob) { ob.remove(); ob = null; } };
  window.obNext = function () {
    if (obStep === 0) {
      const n = $('ob-name').value.trim(), digits = $('ob-phone').value.replace(/\D/g, ''), err = $('ob-error');
      if (n || digits) {
        if (!n) { err.textContent = 'Enter a name, like "Mom".'; return; }
        if (digits.length < 7 || digits.length > 15) { err.textContent = 'Enter a valid phone number (7–15 digits).'; return; }
        const list = getContacts(), id = Date.now(); list.push({ id, name: n, phone: digits, isPrimary: list.length === 0 });
        saveContacts(list); renderContacts(); obContact = { id, name: n, phone: digits };
      }
    }
    if (obStep < OB.length - 1) { obStep++; drawOB(); } else closeOB();
  };
  window.obSkip = function () { if (obStep < OB.length - 1) { obStep++; drawOB(); } else closeOB(); };   /* skip = go forward, save nothing, no validation */
  window.obAllow = function (kind) {
    const ids = { loc: 'ob-loc', mic: 'ob-mic', camera: 'ob-camera', notifications: 'ob-notifications' };
    const names = { loc: 'Location', mic: 'Microphone', camera: 'Camera', notifications: 'Notifications' };
    const b = $(ids[kind]), name = names[kind];
    if (!b) return;
    const ok = () => { if (b.isConnected) { b.textContent = name + ' allowed'; b.classList.add('done'); } };
    const no = () => { if (b.isConnected) b.textContent = name + ' blocked. Allow it in your browser settings.'; };
    if (kind === 'loc') {
      if (navigator.geolocation) {
        b.textContent = 'Checking location…';
        navigator.geolocation.getCurrentPosition(ok, no, { timeout: 12000, maximumAge: 60000 });
      } else no();
    }
    else if (kind === 'mic' || kind === 'camera') {
      const constraints = kind === 'mic' ? { audio: true } : { video: true };
      navigator.mediaDevices && navigator.mediaDevices.getUserMedia ? navigator.mediaDevices.getUserMedia(constraints).then(st => { st.getTracks().forEach(t => t.stop()); ok(); }).catch(no) : no();
    } else if (kind === 'notifications') {
      window.Notification ? Notification.requestPermission().then(permission => permission === 'granted' ? ok() : no()).catch(no) : no();
    }
  };

  applyTheme();
  try { localStorage.removeItem('safeher_lang'); } catch (e) {}   /* saved value of the removed language switch */
  if (!LS.get('safeher_onboarded', '')) { if (getContacts().length) LS.set('safeher_onboarded', '1'); else openOnboarding(); }
  document.addEventListener('keydown', e => {
    if (e.key !== 'Enter') return;
    const t = e.target; if (!t) return;
    if (t.id === 'ob-name' || t.id === 'ob-phone') { e.preventDefault(); window.obNext(); return; }
    if (t.id === 'contact-name' || t.id === 'contact-phone') { e.preventDefault(); window.addContact(); return; }
    const sel = t.id === 'ob-tg-pin' ? '#ob-tg-pin-box [data-tg="pin"]' : t.id === 'ct-tg-pin' ? '#ct-tg-pin-box [data-tg="pin"]' : t.id === 'tgs-pin' ? '#tgs-pin-box [data-tgs="pin"]' : '';
    const b = sel && document.querySelector(sel); if (b && !b.disabled) { e.preventDefault(); b.click(); }
  });
  function isBusyForReload() {
    const sosActive = !!(window.SafeHerSOS && SafeHerSOS.isActive());
    const cdOpen = !!(document.getElementById('sos-countdown') && !document.getElementById('sos-countdown').classList.contains('hidden'));
    const timerOn = !!(window.isSafetyTimerActive && window.isSafetyTimerActive());
    const trackOn = !!(window.isLiveTrackerActive && window.isLiveTrackerActive());
    const fakeOn = !!(window.isFakeCallActive && window.isFakeCallActive());
    const recOn = !!(typeof longRec !== 'undefined' && longRec && (longRec.recorder || longRec.starting));
    return sosActive || cdOpen || timerOn || trackOn || fakeOn || recOn;
  }
  if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
    const hadController = !!navigator.serviceWorker.controller;
    let swRefreshed = false, swPendingReload = false;
    const tryDeferredReload = () => {
      if (swPendingReload && !swRefreshed && !isBusyForReload()) { swRefreshed = true; location.reload(); }
    };
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || swRefreshed) return;
      if (isBusyForReload()) { swPendingReload = true; }
      else { swRefreshed = true; location.reload(); }
    });
    const _closeSW = window.closeSOSActive;
    if (typeof _closeSW === 'function') window.closeSOSActive = function () { const r = _closeSW.apply(this, arguments); setTimeout(tryDeferredReload, 500); return r; };
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') tryDeferredReload(); });
    window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').then(r => { if (r && r.update) r.update().catch(() => {}); }).catch(() => {}));
  }

  updateStatus();
})();

/* Phase 6: modal focus trap + focus return */
(function () {
  const F = 'button:not([disabled]),a[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
  const fc = document.getElementById('fake-call-overlay');
  if (fc) { fc.setAttribute('role', 'dialog'); fc.setAttribute('aria-modal', 'true'); fc.setAttribute('aria-label', 'Incoming call'); }
  const top = () => { const m = [...document.querySelectorAll('[aria-modal="true"]')].filter(e => !e.classList.contains('hidden') && getComputedStyle(e).display !== 'none'); return m[m.length - 1] || null; };
  const items = t => [...t.querySelectorAll(F)].filter(e => e.offsetParent !== null);
  let cur = null, opener = null;
  new MutationObserver(() => {
    const t = top(); if (t === cur) return;
    if (t && !cur) opener = document.activeElement;
    if (t) { const f = items(t); if (f[0] && !t.contains(document.activeElement)) f[0].focus(); }
    else if (opener && document.contains(opener)) { try { opener.focus(); } catch (e) {} opener = null; }
    cur = t;
  }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
  document.addEventListener('keydown', e => {
    if (e.key !== 'Tab') return; const t = top(); if (!t) return;
    const f = items(t); if (!f.length) { e.preventDefault(); return; }
    const a = f[0], z = f[f.length - 1], d = document.activeElement;
    if (!t.contains(d)) { e.preventDefault(); a.focus(); }
    else if (e.shiftKey && d === a) { e.preventDefault(); z.focus(); }
    else if (!e.shiftKey && d === z) { e.preventDefault(); a.focus(); }
  });
})();

/* Shared loading / error state: window.setState(el, 'loading' | 'error', text, retryFn?) */
(function () {
  window.setState = function (el, kind, text, retry) {
    if (!el) return;
    const cur = el.firstElementChild;
    if (cur && cur.classList.contains('state-msg') && cur.dataset.state === kind && !retry) { cur.querySelector('.state-txt').textContent = text; return; }
    const box = document.createElement('div'), ico = document.createElement('span'), t = document.createElement('span');
    box.className = 'state-msg'; box.dataset.state = kind; box.setAttribute('role', kind === 'error' ? 'alert' : 'status');
    ico.className = 'state-ico'; ico.setAttribute('aria-hidden', 'true'); t.className = 'state-txt'; t.textContent = text;
    box.append(ico, t);
    if (retry) { const b = document.createElement('button'); b.type = 'button'; b.className = 'state-retry'; b.textContent = 'Try again'; b.onclick = retry; box.append(b); }
    el.replaceChildren(box);
  };

  /* Tools: the two short pickers become chips, and the timer card shows its ring while idle.
     The native <select>s stay in the DOM (hidden): script.js and ring() still read their .value. */
  (function () {
    const $ = id => document.getElementById(id);
    const fmt = s => { try { return formatTime(s); } catch (e) { return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0'); } };
    function chips(id, label, txt) {
      const sel = $(id); if (!sel || sel.dataset.tm) return null;
      sel.dataset.tm = '1'; sel.classList.add('hidden'); sel.tabIndex = -1; sel.setAttribute('aria-hidden', 'true');
      const g = document.createElement('div'); g.className = 'tm-chips'; g.setAttribute('role', 'group'); g.setAttribute('aria-label', label);
      const paint = () => { let k = 0; [...g.children].forEach((b, i) => { const on = b.dataset.v === sel.value; if (on) k = i; b.classList.toggle('active', on); b.setAttribute('aria-pressed', on ? 'true' : 'false'); }); g.style.setProperty('--i', k); };
      [...sel.options].forEach(o => { const b = document.createElement('button'); b.type = 'button'; b.className = 'tm-chip'; b.dataset.v = o.value; b.textContent = txt(o.value); b.onclick = () => { sel.value = o.value; sel.dispatchEvent(new Event('change', { bubbles: true })); paint(); }; g.append(b); });
      g.style.setProperty('--n', sel.options.length); sel.before(g); paint(); return { g, sel };
    }
    const t = chips('timer-duration', 'Timer length', v => (parseInt(v) / 60) + ' min');
    if (t) {
      const ring = document.createElement('div'), num = document.createElement('b');
      ring.className = 'tm-idle'; ring.setAttribute('aria-hidden', 'true'); ring.append(num);
      const show = () => { num.textContent = fmt(parseInt(t.sel.value) || 120); };
      t.sel.addEventListener('change', show); show(); t.g.before(ring);
    }
    const f = chips('fake-call-delay', 'Call rings after', v => v === '0' ? 'Now' : v + ' sec');
    if (f) { const w = document.createElement('div'), c = document.createElement('span'); w.className = 'tm-field'; c.className = 'tm-cap'; c.textContent = 'Call rings after'; f.g.before(w); w.append(c, f.g); }
  })();
})();
