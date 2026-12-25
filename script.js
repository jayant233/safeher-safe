/* ═══════════════════════════════════════════════════════════════
   SafeHer — Smart Women Safety App  |  script.js
   ───────────────────────────────────────────────────────────────
   Sections:
   [SOUND] [TOAST] [TABS] [LOCATION] [WHATSAPP] [SMS] [SOS]
   [CONTACTS] [CALL] [TIMER] [FAKECALL] [TRACKER] [EVIDENCE]
   [AUDIOREC] (NEW) [INCIDENTS] [TRANSLATOR] (NEW) [INIT]
═══════════════════════════════════════════════════════════════ */


// ── Global State ──────────────────────────────────────────────
let currentLocation     = null;
let safetyTimerInterval = null;
let safetyTimerEndAt    = 0;
let safetyTimerWakeLock = null;
let audioCtx            = null;

// Tracker
let liveWatchId         = null;
let locationHistory     = [];
let lastTrackerUpdate   = null;
let trackerDisplayTimer = null;
let trackerPollTimer    = null;
let trackerWakeLock     = null;
let stationaryAnchor    = null;
let stationaryAlerted   = false;
let activeSOSIncidentId = null;

// Quick evidence (photo + 10-sec audio)
let autoEvidenceEnabled = false;
let quickAudioUrl       = null;
let manualCaptureBusy   = false;

// Long-form audio recorder
let longRec = {
  recorder: null, stream: null, audioCtx: null, analyser: null,
  meterRAF: null, startedAt: 0, durationSec: 60, starting: false,
  wakeLock: null, endTimer: null, tickTimer: null, chunks: [],
};
let savedRecordings = [];

// Translator
let translator = {
  // --- mode ---
  mode: 'online',                 // 'online' | 'offline'

  // --- shared state ---
  finalText: '', interimText: '',
  lastTranslated: '',
  lastTranslatedLang: '',
  translateTimer: null,
  translateGen: 0,
  translateAbort: null,
  chunkCache: new Map(),
  offlineTranslateGen: 0,

  // --- online (Web Speech API) ---
  recognition: null,
  isListening: false,
  wantToListen: false,
  restartTimer: null,
  consecutiveNetErrors: 0,        // for exponential backoff + diagnostic trigger
  nextRetryMs: 280,               // grows on repeated failures

  // --- offline (Vosk + Translator API) ---
  offline: {
    voskReady: false,
    voskLoading: false,
    voskModel: null,
    voskRecognizer: null,
    voskAudioCtx: null,
    voskStream: null,
    voskNode: null,
    voskListening: false,
    voskLoadedLang: null,         // track which language's model is loaded
    aiTranslator: null,           // window.Translator instance if available
    aiTranslatorPair: null,       // e.g. "hi->en"
  },
};


/* ═══════════════════════════════════════════════════════════════
   [SOUND] Web-Audio Sound System
═══════════════════════════════════════════════════════════════ */
function getAudioContext() {
  if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  if (audioCtx.state === 'suspended') audioCtx.resume();
  return audioCtx;
}

function playBeep(freq=440, dur=0.3, vol=0.6, type='sine', delay=0) {
  try {
    const ctx = getAudioContext();
    const osc = ctx.createOscillator();
    const g   = ctx.createGain();
    osc.connect(g); g.connect(ctx.destination);
    osc.type = type;
    osc.frequency.setValueAtTime(freq, ctx.currentTime + delay);
    g.gain.setValueAtTime(vol, ctx.currentTime + delay);
    g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + delay + dur);
    osc.start(ctx.currentTime + delay);
    osc.stop(ctx.currentTime + delay + dur);
  } catch (e) { console.warn('Sound err:', e); }
}

let sosAlarmPlaying = false;
const SOS_ALARM_DURATION_MS = 5000;
let sosAlarmInterval = null;
let sosAlarmOscillators = [];
window._sosAlarmStopTimer = null;
function playSOSAlarm() {
  if (sosAlarmPlaying) return;
  sosAlarmPlaying = true;
  if (window._sosAlarmStopTimer) { clearTimeout(window._sosAlarmStopTimer); window._sosAlarmStopTimer = null; }
  try {
    const ctx = getAudioContext();
    const endAt = ctx.currentTime + SOS_ALARM_DURATION_MS / 1000;
    const siren = ctx.createOscillator();
    const sirenGain = ctx.createGain();
    siren.type = 'sawtooth';
    siren.frequency.setValueAtTime(600, ctx.currentTime);
    sirenGain.gain.setValueAtTime(0.7, ctx.currentTime);
    sirenGain.gain.setValueAtTime(0.7, endAt - 0.12);
    sirenGain.gain.linearRampToValueAtTime(0.001, endAt);
    siren.connect(sirenGain);
    sirenGain.connect(ctx.destination);
    siren.start(ctx.currentTime);
    siren.stop(endAt);
    sosAlarmOscillators = [siren];

    let high = false;
    sosAlarmInterval = setInterval(() => {
      high = !high;
      siren.frequency.setTargetAtTime(high ? 1400 : 600, ctx.currentTime, 0.04);
    }, 180);

    window._sosAlarmStopTimer = setTimeout(() => {
      window._sosAlarmStopTimer = null;
      clearInterval(sosAlarmInterval);
      sosAlarmInterval = null;
      sosAlarmOscillators = [];
      sosAlarmPlaying = false;
    }, SOS_ALARM_DURATION_MS);
  } catch(e) {
    if (window._sosAlarmStopTimer) { clearTimeout(window._sosAlarmStopTimer); window._sosAlarmStopTimer = null; }
    clearInterval(sosAlarmInterval);
    sosAlarmInterval = null;
    sosAlarmOscillators = [];
    sosAlarmPlaying = false;
    console.warn('SOS alarm err:', e);
  }
}

function playSuccessSound()   { playBeep(523,0.15,0.4,'sine',0); playBeep(659,0.15,0.4,'sine',0.15); playBeep(784,0.25,0.4,'sine',0.30); }
function playWarningBeep()    { playBeep(600,0.2,0.6,'triangle',0); playBeep(600,0.2,0.6,'triangle',0.3); }
function playAlertChime()     { playBeep(880,0.2,0.35,'sine',0); playBeep(660,0.3,0.3,'sine',0.2); }
function playTimerTick()      { playBeep(300,0.05,0.15,'sine',0); }
function playCountdownUrgent(){ playBeep(700,0.1,0.5,'square',0); }


/* ═══════════════════════════════════════════════════════════════
   [TOAST] Status Toast
═══════════════════════════════════════════════════════════════ */
function showStatus(message, type = '', duration = 4000) {
  const toast = document.getElementById('status-toast');
  toast.textContent = message;
  toast.className   = `status-toast ${type}`.trim();
  toast.classList.remove('hidden');
  clearTimeout(window._toastTimer);
  window._toastTimer = setTimeout(() => toast.classList.add('hidden'), duration);
}


/* ═══════════════════════════════════════════════════════════════
   [TABS] Tab Navigation
═══════════════════════════════════════════════════════════════ */
function switchTab(tabName) {
  document.querySelectorAll('.tab-section').forEach(s => s.classList.add('hidden'));
  document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
  document.getElementById(`tab-${tabName}`).classList.remove('hidden');
  document.querySelector(`[data-tab="${tabName}"]`).classList.add('active');
  if (tabName === 'safety')     renderIncidents();
  if (tabName === 'translator') initTranslatorIfNeeded();
}


/* ═══════════════════════════════════════════════════════════════
   [LOCATION] GPS fetch + share helpers
═══════════════════════════════════════════════════════════════ */
function fetchLocation() {
  getAudioContext();
  const locBox = document.getElementById('location-display');
  if (!currentLocation) window.setState?.(locBox, 'loading', 'Getting your location…');
  showStatus('Fetching your location... please wait', 'info', 15000);
  if (!navigator.geolocation) { showStatus('Your browser does not support location.', ''); if (!currentLocation) window.setState?.(locBox, 'error', 'Your browser does not support location.'); return; }
  navigator.geolocation.getCurrentPosition(
    (position) => {
      const lat = position.coords.latitude.toFixed(6);
      const lng = position.coords.longitude.toFixed(6);
      currentLocation = { lat, lng };
      const mapsLink = buildMapsLink(lat, lng);
      displayLocationOnScreen(lat, lng, mapsLink);
      setupWhatsAppShare(mapsLink);
      playSuccessSound();
      showStatus('Location fetched! Tap "Share via WhatsApp" to send it.', 'success');
    },
    (error) => {
      let msg = '';
      switch (error.code) {
        case error.PERMISSION_DENIED:    msg = 'Location blocked. Click in browser address bar → Allow Location.'; break;
        case error.POSITION_UNAVAILABLE: msg = 'Location unavailable. Check internet.'; break;
        case error.TIMEOUT:              msg = 'Location timed out. Try again.'; break;
        default:                         msg = 'Could not get location.';
      }
      showStatus(msg, '', 8000);
      if (!currentLocation) window.setState?.(locBox, 'error', msg, fetchLocation);
    },
    { timeout: 15000, maximumAge: 0, enableHighAccuracy: true }
  );
}

function buildMapsLink(lat, lng) { return `https://www.google.com/maps?q=${lat},${lng}`; }

function displayLocationOnScreen(lat, lng, mapsLink) {
  document.getElementById('location-display').innerHTML = `
    <div class="location-result">
      <span class="location-coords">Lat: ${lat}  |  Long: ${lng}</span>
      <a href="${mapsLink}" target="_blank" class="location-link">Open in Google Maps ↗</a>
    </div>`;
}

function buildSOSMessage(mapsLink) {
  return `🚨 EMERGENCY! I need help immediately.\n📍 My live location: ${mapsLink}\nPlease call me or come to my location NOW.`;
}

function formatForWhatsApp(phone) {
  let num = String(phone || '').replace(/\D/g, '');
  if (num.length === 10) num = '91' + num;
  return num;
}

function formatTelHref(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (!digits) return '';
  return digits.length > 10 ? '+' + digits : digits;
}
window.formatTelHref = formatTelHref;


/* ═══════════════════════════════════════════════════════════════
   [WHATSAPP] Step-by-step Queue
═══════════════════════════════════════════════════════════════ */
let waQueue = [], waQueueIndex = 0, waQueueMessage = '';

function startWhatsAppQueue() {
  const contacts = getContacts();
  const mapsLink = window._currentMapsLink || (currentLocation
    ? buildMapsLink(currentLocation.lat, currentLocation.lng) : null);
  if (contacts.length === 0) { showStatus('No contacts saved. Go to Contacts tab first.', '', 5000); return; }
  if (!mapsLink)             { showStatus('Tap "Get Location" first, then share.', '', 5000); return; }

  waQueue = contacts; waQueueIndex = 0;
  waQueueMessage = buildSOSMessage(mapsLink);

  document.getElementById('wa-start-btn').classList.add('hidden');
  document.getElementById('wa-queue-area').classList.remove('hidden');
  showCurrentQueueContact();
  playAlertChime();
}

function showCurrentQueueContact() {
  const contact = waQueue[waQueueIndex];
  if (!contact) return;
  const total = waQueue.length, current = waQueueIndex + 1, remaining = total - current;
  document.getElementById('wa-queue-contact-name').textContent = contact.name + (contact.isPrimary ? ' ' : '');
  document.getElementById('wa-queue-contact-num').textContent  = contact.phone.length === 10 ? contact.phone.slice(0, 5) + ' ' + contact.phone.slice(5) : '+' + contact.phone;
  document.getElementById('wa-queue-progress').textContent =
    `Contact ${current} of ${total}${remaining > 0 ? ` · ${remaining} more after this` : ' · Last one!'}`;
  const btn = document.getElementById('wa-open-btn');
  btn.textContent = `Open WhatsApp for ${contact.name}`;
  btn.disabled = false;
}

function openNextWhatsApp() {
  const contact = waQueue[waQueueIndex];
  if (!contact) return;
  const waNum = formatForWhatsApp(contact.phone);
  window.open(`https://wa.me/${waNum}?text=${encodeURIComponent(waQueueMessage)}`, '_blank', 'noopener');
  playAlertChime();
  waQueueIndex++;
  if (waQueueIndex < waQueue.length) {
    showCurrentQueueContact();
    showStatus(`Opened for ${contact.name}. Tap Send, then come back for next.`, 'success', 4000);
  } else {
    document.getElementById('wa-queue-area').classList.add('hidden');
    const startBtn = document.getElementById('wa-start-btn');
    startBtn.classList.remove('hidden');
    startBtn.textContent = 'All Done! Share Again?';
    playSuccessSound();
    showStatus(`WhatsApp opened for all ${waQueue.length} contacts!`, 'success', 6000);
  }
}

function setupWhatsAppShare(mapsLink) {
  const contacts  = getContacts();
  const shareCard = document.getElementById('share-card');
  shareCard.classList.remove('hidden');
  window._currentMapsLink = mapsLink;

  const queueArea = document.getElementById('wa-queue-area');
  const startBtn  = document.getElementById('wa-start-btn');
  if (queueArea) queueArea.classList.add('hidden');
  if (startBtn)  { startBtn.classList.remove('hidden'); startBtn.textContent = 'Share to ALL via WhatsApp'; }

  loadF2SKey();

  const msgText      = buildSOSMessage(mapsLink);
  const contactsArea = document.getElementById('whatsapp-contacts-area');
  if (!contactsArea) return;

  if (contacts.length === 0) {
    const encoded = encodeURIComponent(msgText);
    contactsArea.innerHTML = `
      <a href="https://wa.me/?text=${encoded}" target="_blank" rel="noopener" class="btn-whatsapp"
         onclick="playAlertChime()">Share via WhatsApp</a>
      <p class="muted-text small">No contacts saved — WhatsApp will open and you pick a person.</p>`;
    return;
  }

  contactsArea.replaceChildren();
  const lead = document.createElement('p');
  lead.className = 'muted-text small wa-lead';
  lead.textContent = 'Or send to one person:';
  contactsArea.appendChild(lead);

  contacts.forEach(c => {
    const waNum = formatForWhatsApp(c.phone);
    const waURL = `https://wa.me/${waNum}?text=${encodeURIComponent(msgText)}`;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn-whatsapp-contact';
    btn.innerHTML = `
      <div class="contact-wa-avatar">${escapeHtml(c.name.charAt(0).toUpperCase())}</div>
      <div class="contact-wa-info">
        <div class="contact-wa-name">${escapeHtml(c.name)}</div>
        <div class="contact-wa-num">${c.phone.length === 10 ? escapeHtml(c.phone.slice(0, 5) + ' ' + c.phone.slice(5)) : '+' + escapeHtml(c.phone)}</div>
      </div>`;
    btn.addEventListener('click', () => {
      window.open(waURL, '_blank', 'noopener');
      playAlertChime();
      showStatus('WhatsApp opened for ' + c.name + '!', 'info', 3000);
    });
    contactsArea.appendChild(btn);
  });
}

function refreshShareCardIfOpen() {
  const sc = document.getElementById('share-card');
  const link = window._currentMapsLink || (currentLocation ? buildMapsLink(currentLocation.lat, currentLocation.lng) : null);
  if (sc && !sc.classList.contains('hidden') && link) setupWhatsAppShare(link);
}
window.refreshShareCardIfOpen = refreshShareCardIfOpen;


/* ═══════════════════════════════════════════════════════════════
   [SMS] Fast2SMS Bulk (via first-party /api/sms Vercel function)
═══════════════════════════════════════════════════════════════ */
const F2S_MASK = '••••••••••••••••••••';

function readStoredF2SKey() {
  try {
    const k = localStorage.getItem('safeher_f2s_key') || '';
    return k && !/^•+$/.test(k) ? k : '';
  } catch (e) { return ''; }
}

function saveF2SKey() {
  const inp = document.getElementById('f2s-key-input');
  const key = (inp?.value || '').trim();
  if (key === F2S_MASK && readStoredF2SKey()) {
    updateF2SKeyStatus();
    showStatus('Fast2SMS key is already saved.', 'info', 3000);
    return;
  }
  if (!key || key.length < 10 || /^•+$/.test(key)) {
    showStatus('Please paste a valid Fast2SMS API key.', '');
    return;
  }
  try { localStorage.setItem('safeher_f2s_key', key); } catch (e) { showStatus('Could not save API key on this browser.', ''); return; }
  if (inp) inp.value = F2S_MASK;
  updateF2SKeyStatus();
  playSuccessSound();
  showStatus('Fast2SMS key saved!', 'success', 4000);
}

function loadF2SKey() {
  const saved = readStoredF2SKey();
  const inp = document.getElementById('f2s-key-input');
  if (saved && inp) inp.value = F2S_MASK;
  updateF2SKeyStatus();
}

function updateF2SKeyStatus() {
  const el = document.getElementById('f2s-status');
  if (!el) return;
  const key = readStoredF2SKey();
  if (key) { el.textContent = 'API key saved — SMS ready to fire on SOS.'; el.dataset.state = 'ok'; }
  else     { el.textContent = 'No key saved. Add your Fast2SMS API key above.'; el.dataset.state = 'warn'; }
}

async function sendSMSToAll() {
  const apiKey = readStoredF2SKey();
  const contacts = getContacts();
  const resultEl = document.getElementById('sms-result');
  const sendBtn = document.getElementById('sms-send-btn');

  if (!apiKey) {
    if (resultEl) { resultEl.className='sms-result error'; resultEl.textContent='No API key. Save your Fast2SMS key first.'; resultEl.classList.remove('hidden'); }
    showStatus('Fast2SMS key not saved.', '', 5000); return false;
  }
  if (contacts.length === 0) {
    if (resultEl) { resultEl.className='sms-result error'; resultEl.textContent='No contacts saved.'; resultEl.classList.remove('hidden'); }
    return false;
  }
  if (navigator.onLine === false) {
    if (resultEl) { resultEl.className='sms-result error'; resultEl.textContent='You are offline. SMS cannot be sent right now.'; resultEl.classList.remove('hidden'); }
    showStatus('You are offline. SMS was not sent.', '', 5000); return false;
  }

  const mapsLink = window._currentMapsLink || (currentLocation
    ? buildMapsLink(currentLocation.lat, currentLocation.lng) : 'Location unavailable');
  const message = `EMERGENCY! I need help. Location: ${mapsLink} Please call me NOW. -SafeHer`;

  const numbers = [...new Set(
    contacts.map(c => String(c.phone || '').replace(/\D/g, '').slice(-10)).filter(n => n.length === 10)
  )];

  if (!numbers.length) {
    if (resultEl) { resultEl.className='sms-result error'; resultEl.textContent='No valid 10-digit phone numbers.'; resultEl.classList.remove('hidden'); }
    return false;
  }

  if (sendBtn) { sendBtn.disabled = true; sendBtn.textContent = 'Sending SMS...'; }
  if (resultEl) { resultEl.className='sms-result sending'; resultEl.textContent=`Sending SMS to ${numbers.length} contact(s)...`; resultEl.classList.remove('hidden'); }
  playAlertChime();

  const ctl = typeof AbortController === 'function' ? new AbortController() : null;
  const timeoutId = setTimeout(() => ctl && ctl.abort(), 12000);

  try {
    if (!/^https?:$/.test(location.protocol)) throw new Error('Open SafeHer from its hosted Vercel URL to send automatic SMS.');
    const response = await fetch('api/sms', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiKey, numbers, message }),
      signal: ctl ? ctl.signal : undefined,
    });
    const data = await response.json().catch(() => null);

    if (data && data.ok) {
      if (resultEl) { resultEl.className='sms-result success'; resultEl.textContent=`SMS sent to ${numbers.length} contact(s): ${contacts.map(c=>c.name).join(', ')}`; }
      if (sendBtn) sendBtn.textContent = 'SMS Sent!';
      playSuccessSound();
      showStatus(`SMS sent to all ${numbers.length} contacts!`, 'success', 5000);
      return true;
    }

    if (!data && [404, 405, 501].indexOf(response.status) !== -1) {
      throw new Error('SMS API is only available on the hosted Vercel deployment.');
    }
    throw new Error((data && data.message) || 'Fast2SMS could not deliver the SMS.');
  } catch (error) {
    const msg = error && error.name === 'AbortError' ? 'SMS request timed out. Try again.' : (error.message || 'SMS failed.');
    if (resultEl) { resultEl.className='sms-result error'; resultEl.textContent=`SMS failed: ${msg}`; }
    if (sendBtn) sendBtn.textContent = 'Send SMS to All Contacts Now';
    showStatus('SMS failed.', '', 6000);
    console.error('Fast2SMS error:', error);
    return false;
  } finally {
    clearTimeout(timeoutId);
    if (sendBtn) sendBtn.disabled = false;
  }
}

async function autoSendSOSSMS() {
  if (!readStoredF2SKey()) return;
  await sendSMSToAll();
}

function shareLocationToAll() { startWhatsAppQueue(); }


/* ═══════════════════════════════════════════════════════════════
   [SOS] Master SOS Trigger + Resource Preemption + GPS Sync
═══════════════════════════════════════════════════════════════ */
function preemptForSOS() {
  try { cancelFakeCall(true); } catch (e) {}
  try { if (longRec.recorder || longRec.starting) stopAudioRecording(); } catch (e) {}
  try { if (translator.wantToListen) stopTranslatorListening(); } catch (e) {}
  try { if (translator.offline.voskListening) stopOfflineVoice(); } catch (e) {}
}
window.preemptForSOS = preemptForSOS;

function onSOSLocationFix(lat, lng, mapsLink) {
  if (!activeSOSIncidentId) return;
  const incidents = getIncidents();
  const idx = incidents.findIndex(inc => inc.id === activeSOSIncidentId);
  if (idx !== -1 && incidents[idx].lat === 'Unavailable') {
    incidents[idx].lat = lat;
    incidents[idx].lng = lng;
    incidents[idx].mapsLink = mapsLink;
    incidents[idx].notes = 'SOS triggered by user (location acquired)';
    saveIncidents(incidents);
    renderIncidents();
  }
}
window.onSOSLocationFix = onSOSLocationFix;

function triggerSOS() {
  preemptForSOS();
  playSOSAlarm();
  showStatus('SOS ACTIVATED! Getting your location...', '', 20000);

  const sosBtn = document.getElementById('sos-btn');
  if (sosBtn) {
    sosBtn.style.transform = 'scale(1.1)';
    setTimeout(() => sosBtn.style.transform = '', 300);
  }

  if (autoEvidenceEnabled) captureEvidenceAuto();

  const finishSOS = (lat, lng, note) => {
    if (lat && lng) {
      currentLocation = { lat, lng };
      const mapsLink = buildMapsLink(lat, lng);
      displayLocationOnScreen(lat, lng, mapsLink);
      setupWhatsAppShare(mapsLink);
      activeSOSIncidentId = logIncident(lat, lng, note || 'SOS triggered by user');
      showStatus('Location found! Calling emergency contact...', '', 8000);
    } else {
      activeSOSIncidentId = logIncident(null, null, note || 'SOS triggered — location unavailable');
      showStatus('Location unavailable. Calling contact anyway...', '', 6000);
    }
    autoSendSOSSMS();
    callPrimaryContact();
  };

  /* When SafeHerAlerts is active, share its single GPS pipeline instead of racing two getCurrentPosition calls */
  if (window.SafeHerAlerts && typeof window.SafeHerAlerts.isActive === 'function' && window.SafeHerAlerts.isActive() && typeof window.SafeHerAlerts.waitForFix === 'function') {
    window.SafeHerAlerts.waitForFix(8000).then(fix => {
      if (fix && typeof fix.lat === 'number' && typeof fix.lng === 'number') {
        finishSOS(fix.lat.toFixed(6), fix.lng.toFixed(6), 'SOS triggered by user');
      } else {
        finishSOS(null, null, 'SOS triggered — location unavailable');
      }
    });
    return;
  }

  if (!navigator.geolocation) {
    finishSOS(null, null, 'SOS triggered — location unavailable');
    return;
  }

  navigator.geolocation.getCurrentPosition(
    (position) => finishSOS(position.coords.latitude.toFixed(6), position.coords.longitude.toFixed(6), 'SOS triggered by user'),
    () => finishSOS(null, null, 'SOS triggered — location unavailable'),
    { timeout: 10000, enableHighAccuracy: true, maximumAge: 0 }
  );
}


/* ═══════════════════════════════════════════════════════════════
   [CONTACTS]
═══════════════════════════════════════════════════════════════ */
function getContacts() {
  try {
    const raw = JSON.parse(localStorage.getItem('safeher_contacts') || '[]');
    if (!Array.isArray(raw)) return [];
    return raw.filter(c => c && typeof c.name === 'string' && c.name.trim() && c.phone != null)
      .map(c => ({ id: c.id, name: c.name.trim(), phone: String(c.phone).replace(/\D/g, ''), isPrimary: !!c.isPrimary }))
      .filter(c => c.phone.length >= 7);
  } catch (e) { return []; }
}
function saveContacts(list)  { try { localStorage.setItem('safeher_contacts', JSON.stringify(list)); } catch (e) { showStatus('Could not save contacts on this browser.', ''); } }
function getPrimaryContact() { const c = getContacts(); return c.find(x => x.isPrimary) || c[0] || null; }

function addContact() {
  getAudioContext();
  const name  = document.getElementById('contact-name').value.trim();
  const phone = document.getElementById('contact-phone').value.trim().replace(/\D/g, '');
  if (!name || !phone)  { showStatus('Please enter both name and phone.', ''); return; }
  if (phone.length < 7) { showStatus('Phone number too short.', ''); return; }

  const contacts = getContacts();
  const norm = p => p.slice(-10);
  if (contacts.some(c => c.phone === phone || (phone.length >= 10 && c.phone.length >= 10 && norm(c.phone) === norm(phone)))) {
    const errEl = document.getElementById('contact-error');
    if (errEl) errEl.textContent = 'This phone number is already in your contacts.';
    showStatus('This phone number is already saved.', '', 4000);
    return;
  }
  const id = Date.now() + (contacts.some(c => c.id === Date.now()) ? 1 : 0);
  contacts.push({ id, name, phone, isPrimary: contacts.length === 0 });
  saveContacts(contacts);
  document.getElementById('contact-name').value  = '';
  document.getElementById('contact-phone').value = '';
  playSuccessSound();
  renderContacts();
  refreshShareCardIfOpen();
  showStatus(`${name} added as emergency contact!`, 'success');
}

function deleteContact(id) {
  let contacts  = getContacts();
  const deleted = contacts.find(c => c.id === id);
  contacts      = contacts.filter(c => c.id !== id);
  if (deleted?.isPrimary && contacts.length > 0) contacts[0].isPrimary = true;
  saveContacts(contacts);
  renderContacts();
  refreshShareCardIfOpen();
  showStatus('Contact removed.', 'info');
}

function setPrimaryContact(id) {
  const contacts = getContacts().map(c => ({ ...c, isPrimary: String(c.id) === String(id) }));
  saveContacts(contacts);
  renderContacts();
  refreshShareCardIfOpen();
  const primary = contacts.find(c => c.isPrimary);
  playSuccessSound();
  if (primary) showStatus(`${primary.name} is now your primary contact.`, 'success');
}

function renderContacts() {
  const contacts = getContacts();
  const listEl   = document.getElementById('contacts-list');
  if (contacts.length === 0) { listEl.innerHTML = '<p class="muted-text">No contacts saved yet.</p>'; return; }
  listEl.innerHTML = contacts.map(c => `
    <div class="contact-item ${c.isPrimary ? 'primary-contact' : ''}">
      <div class="contact-avatar">${escapeHtml(c.name.charAt(0).toUpperCase())}</div>
      <div class="contact-info">
        <div class="contact-name">${escapeHtml(c.name)} ${c.isPrimary ? '<span class="primary-badge">PRIMARY</span>' : ''}</div>
        <div class="contact-phone">+${escapeHtml(c.phone)}</div>
      </div>
      <div class="contact-actions">
        ${!c.isPrimary ? `<button class="contact-action-btn" onclick="setPrimaryContact(${JSON.stringify(c.id).replace(/"/g, '&quot;')})" title="Set as primary"></button>` : ''}
        <button class="contact-action-btn" onclick="deleteContact(${JSON.stringify(c.id).replace(/"/g, '&quot;')})" title="Delete"></button>
      </div>
    </div>`).join('');
}


/* ═══════════════════════════════════════════════════════════════
   [CALL] Tel + WhatsApp call popup
═══════════════════════════════════════════════════════════════ */
function callPrimaryContact() {
  const contact = getPrimaryContact();
  if (!contact) { showStatus('No emergency contact saved! Go to Contacts tab first.', '', 8000); return; }
  showStatus(`Calling ${contact.name} (${contact.phone})... Stay safe!`, '', 10000);
  showCallOptions(contact);
}

function showCallOptions(contact) {
  const existing = document.getElementById('call-options-popup');
  if (existing) existing.remove();
  const waNumber = formatForWhatsApp(contact.phone);
  const telHref = formatTelHref(contact.phone);

  const popup = document.createElement('div');
  popup.id = 'call-options-popup';
  popup.className = 'call-popup';
  popup.setAttribute('role', 'dialog');
  popup.setAttribute('aria-modal', 'true');
  popup.setAttribute('aria-label', 'Call options');
  const close = () => popup.remove();
  popup.innerHTML = `
    <div class="call-card">
      <h3 class="call-card-title">Calling ${escapeHtml(contact.name)}</h3>
      <p class="call-card-num">${contact.phone.length === 10 ? escapeHtml(contact.phone.slice(0, 5) + ' ' + contact.phone.slice(5)) : '+' + escapeHtml(contact.phone)}</p>
      <a class="call-opt call-opt-phone" href="tel:${escapeHtml(telHref)}" data-close>Normal phone call</a>
      <a class="call-opt call-opt-wa" href="https://wa.me/${waNumber}" target="_blank" rel="noopener" data-close>WhatsApp call</a>
      <button type="button" class="call-opt call-opt-msg" data-msg>WhatsApp message + location</button>
      <button type="button" class="call-opt-dismiss" data-close>Dismiss</button>
    </div>`;
  popup.addEventListener('click', e => {
    if (e.target === popup || e.target.closest('[data-close]')) close();
    else if (e.target.closest('[data-msg]')) { sendWhatsAppSOS(waNumber); close(); }
  });
  popup.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
  document.body.appendChild(popup);
  popup.querySelector('.call-opt').focus();
}

function sendWhatsAppSOS(waNumber) {
  let msg = '🚨 EMERGENCY! I need help immediately.\n';
  if (currentLocation) {
    msg += `📍 My live location: ${buildMapsLink(currentLocation.lat, currentLocation.lng)}\n`;
  } else {
    msg += '📍 (Location unavailable — please call me)\n';
  }
  msg += 'Please call me or come to my location NOW!';
  window.open(`https://wa.me/${waNumber}?text=${encodeURIComponent(msg)}`, '_blank', 'noopener');
  showStatus(`Opening WhatsApp for ${waNumber}...`, 'success', 4000);
}


/* ═══════════════════════════════════════════════════════════════
   [TIMER] Wall-clock Safety Timer (persists across reloads + Wake Lock)
═══════════════════════════════════════════════════════════════ */
const TIMER_STORAGE_KEY = 'safeher_safety_timer';
let timerSecondsLeft = 0;
let lastTimerTickSec = -1;
window._timerTotalSeconds = 120;

function setTimerChipsDisabled(disabled) {
  const card = document.getElementById('timer-duration')?.closest('.card');
  if (!card) return;
  card.querySelectorAll('.tm-chip').forEach(b => { b.disabled = !!disabled; });
}

async function acquireTimerWakeLock() {
  try {
    if (!safetyTimerInterval || !navigator.wakeLock || !navigator.wakeLock.request) return;
    const sentinel = await navigator.wakeLock.request('screen');
    if (!safetyTimerInterval) { sentinel.release().catch(() => {}); return; }
    if (safetyTimerWakeLock && safetyTimerWakeLock !== sentinel) safetyTimerWakeLock.release().catch(() => {});
    safetyTimerWakeLock = sentinel;
  } catch (e) {}
}

function releaseTimerWakeLock() {
  if (safetyTimerWakeLock) {
    try { safetyTimerWakeLock.release().catch(() => {}); } catch (e) {}
    safetyTimerWakeLock = null;
  }
}

function persistSafetyTimer(endAt, totalSec) {
  try {
    if (endAt && totalSec) localStorage.setItem(TIMER_STORAGE_KEY, JSON.stringify({ endAt, totalSec }));
    else localStorage.removeItem(TIMER_STORAGE_KEY);
  } catch (e) {}
}

function syncSafetyTimerTick() {
  if (!safetyTimerInterval || !safetyTimerEndAt) return;
  const remaining = Math.max(0, Math.ceil((safetyTimerEndAt - Date.now()) / 1000));
  if (remaining === lastTimerTickSec) return;
  lastTimerTickSec = remaining;
  timerSecondsLeft = remaining;
  updateTimerDisplay();
  if (remaining > 0) {
    playTimerTick();
    if (remaining <= 10) playCountdownUrgent();
    return;
  }
  clearInterval(safetyTimerInterval);
  safetyTimerInterval = null;
  safetyTimerEndAt = 0;
  lastTimerTickSec = -1;
  persistSafetyTimer(0, 0);
  releaseTimerWakeLock();
  setTimerChipsDisabled(false);
  document.getElementById('timer-start-btn').classList.remove('hidden');
  document.getElementById('timer-cancel-btn').classList.add('hidden');
  document.getElementById('timer-display').classList.add('hidden');
  try {
    if ('Notification' in window && Notification.permission === 'granted') {
      new Notification('SafeHer Safety Timer Expired', { body: 'SOS has been triggered automatically.' });
    }
  } catch (e) {}
  showStatus('Timer expired! SOS triggered automatically!', '', 10000);
  triggerSOS();
}

function launchSafetyTimerLoop(endAt, totalSec, silent = false) {
  if (safetyTimerInterval) clearInterval(safetyTimerInterval);
  safetyTimerEndAt = endAt;
  window._timerTotalSeconds = totalSec;
  timerSecondsLeft = Math.max(1, Math.ceil((endAt - Date.now()) / 1000));
  lastTimerTickSec = timerSecondsLeft;
  persistSafetyTimer(endAt, totalSec);

  document.getElementById('timer-start-btn').classList.add('hidden');
  document.getElementById('timer-cancel-btn').classList.remove('hidden');
  document.getElementById('timer-display').classList.remove('hidden');
  setTimerChipsDisabled(true);
  updateTimerDisplay();
  if (!silent) {
    playAlertChime();
    showStatus(`Safety timer started for ${formatTime(timerSecondsLeft)}.`, 'info', 5000);
  }
  safetyTimerInterval = setInterval(syncSafetyTimerTick, 250);
  acquireTimerWakeLock();
}

function startSafetyTimer() {
  getAudioContext();
  const totalSec = parseInt(document.getElementById('timer-duration').value, 10) || 120;
  launchSafetyTimerLoop(Date.now() + totalSec * 1000, totalSec, false);
}

function restoreSafetyTimer() {
  try {
    const raw = JSON.parse(localStorage.getItem(TIMER_STORAGE_KEY) || 'null');
    if (!raw || typeof raw.endAt !== 'number' || typeof raw.totalSec !== 'number') return;
    if (raw.endAt > Date.now()) {
      const sel = document.getElementById('timer-duration');
      if (sel && [...sel.options].some(o => Number(o.value) === raw.totalSec)) sel.value = String(raw.totalSec);
      launchSafetyTimerLoop(raw.endAt, raw.totalSec, true);
      showStatus(`Safety timer resumed (${formatTime(timerSecondsLeft)} remaining).`, 'info', 5000);
    } else {
      persistSafetyTimer(0, 0);
    }
  } catch (e) { persistSafetyTimer(0, 0); }
}

function cancelSafetyTimer() {
  clearInterval(safetyTimerInterval);
  safetyTimerInterval = null;
  safetyTimerEndAt = 0;
  lastTimerTickSec = -1;
  persistSafetyTimer(0, 0);
  releaseTimerWakeLock();
  setTimerChipsDisabled(false);
  document.getElementById('timer-start-btn').classList.remove('hidden');
  document.getElementById('timer-cancel-btn').classList.add('hidden');
  document.getElementById('timer-display').classList.add('hidden');
  playSuccessSound();
  showStatus('Safety timer cancelled. You are safe!', 'success');
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && safetyTimerInterval) {
    syncSafetyTimerTick();
    acquireTimerWakeLock();
  }
});
window.addEventListener('focus', () => { if (safetyTimerInterval) syncSafetyTimerTick(); });
window.isSafetyTimerActive = () => !!safetyTimerInterval;

function updateTimerDisplay() {
  document.getElementById('timer-countdown').textContent = formatTime(timerSecondsLeft);
}

function formatTime(secs) {
  const safe = Math.max(0, Math.floor(Number(secs) || 0));
  const m = Math.floor(safe / 60).toString().padStart(2, '0');
  const s = (safe % 60).toString().padStart(2, '0');
  return `${m}:${s}`;
}


/* ═══════════════════════════════════════════════════════════════
   [FAKECALL] Instant-Stop Looping Ringtone + Vibration
═══════════════════════════════════════════════════════════════ */
let ringActive = false;
let ringMasterGain = null;
let ringOscs = [];
let ringLoopTimer = null;
let ringVibTimer = null;
let fakeCallDelayTimer = null;

const ANDROID_MELODY = [
  [659,0.12,0.5],[784,0.12,0.5],[988,0.12,0.55],[1047,0.18,0.6],
  [988,0.10,0.45],[1047,0.28,0.65],
  [784,0.12,0.45],[880,0.12,0.50],[988,0.20,0.55],[1047,0.35,0.65],
  [988,0.10,0.40],[880,0.10,0.40],[784,0.10,0.40],[659,0.30,0.50],
  [0,0.70,0.0],
];

function buzzRingPattern() {
  try {
    if (localStorage.getItem('safeher_vibrate') === '0') return;
    if (navigator.vibrate) navigator.vibrate([450, 300, 450, 1000]);
  } catch (e) {}
}

function scheduleRingCycle(startTime) {
  if (!ringActive) return;
  try {
    const ctx = getAudioContext();
    if (!ringMasterGain) {
      ringMasterGain = ctx.createGain();
      ringMasterGain.gain.setValueAtTime(1, ctx.currentTime);
      ringMasterGain.connect(ctx.destination);
    }
    let offset = 0, cycleDuration = 0;
    ANDROID_MELODY.forEach(([freq, dur, vol]) => {
      cycleDuration += dur;
      if (freq === 0) { offset += dur; return; }
      const osc  = ctx.createOscillator();
      const gain = ctx.createGain();
      const vibrato     = ctx.createOscillator();
      const vibratoGain = ctx.createGain();
      vibrato.frequency.value = 5.5; vibratoGain.gain.value = 6;
      vibrato.connect(vibratoGain); vibratoGain.connect(osc.frequency);
      osc.connect(gain); gain.connect(ringMasterGain);
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, startTime + offset);
      const t = startTime + offset;
      gain.gain.setValueAtTime(0, t);
      gain.gain.linearRampToValueAtTime(vol, t + 0.015);
      gain.gain.setValueAtTime(vol * 0.85, t + dur * 0.4);
      gain.gain.linearRampToValueAtTime(0.001, t + dur - 0.01);
      vibrato.start(t); vibrato.stop(t + dur + 0.02);
      osc.start(t);     osc.stop(t + dur + 0.02);
      ringOscs.push(osc, vibrato);
      offset += dur;
    });
    ringLoopTimer = setTimeout(() => {
      ringOscs = [];
      if (ringActive) scheduleRingCycle(getAudioContext().currentTime + 0.05);
    }, (cycleDuration - 0.08) * 1000);
  } catch (e) { console.warn('Ringtone err:', e); }
}

function startRingtone() {
  stopRingtone();
  ringActive = true;
  scheduleRingCycle(getAudioContext().currentTime + 0.05);
  buzzRingPattern();
  ringVibTimer = setInterval(() => { if (ringActive) buzzRingPattern(); }, 2600);
}

function stopRingtone() {
  ringActive = false;
  if (ringLoopTimer) { clearTimeout(ringLoopTimer); ringLoopTimer = null; }
  if (ringVibTimer) { clearInterval(ringVibTimer); ringVibTimer = null; }
  try { if (navigator.vibrate) navigator.vibrate(0); } catch (e) {}
  if (ringMasterGain) {
    try {
      const ctx = audioCtx;
      if (ctx) {
        ringMasterGain.gain.cancelScheduledValues(ctx.currentTime);
        ringMasterGain.gain.setValueAtTime(ringMasterGain.gain.value, ctx.currentTime);
        ringMasterGain.gain.linearRampToValueAtTime(0.0001, ctx.currentTime + 0.02);
      }
      const oldGain = ringMasterGain;
      setTimeout(() => { try { oldGain.disconnect(); } catch (e) {} }, 40);
    } catch (e) {}
    ringMasterGain = null;
  }
  const oscs = ringOscs.splice(0);
  oscs.forEach(o => { try { o.stop(); } catch (e) {} try { o.disconnect(); } catch (e) {} });
}

function startFakeCall() {
  getAudioContext();
  if (fakeCallDelayTimer) { clearTimeout(fakeCallDelayTimer); fakeCallDelayTimer = null; }
  const callerName = document.getElementById('fake-caller-input').value.trim() || 'Mom';
  const delaySecs  = parseInt(document.getElementById('fake-call-delay').value, 10) || 0;
  if (delaySecs === 0) showFakeCall(callerName);
  else {
    showStatus(`Fake call from "${callerName}" coming in ${delaySecs} seconds...`, 'info', (delaySecs + 1) * 1000);
    fakeCallDelayTimer = setTimeout(() => { fakeCallDelayTimer = null; showFakeCall(callerName); }, delaySecs * 1000);
  }
}

function showFakeCall(name) {
  /* Never cover an active real SOS screen */
  if (window.SafeHerSOS && window.SafeHerSOS.isActive() && !window.SafeHerSOS.state().practice) return;
  document.getElementById('fake-caller-name').textContent = name;
  document.getElementById('fake-call-overlay').classList.remove('hidden');
  startRingtone();
}

function cancelFakeCall(silent = false) {
  if (fakeCallDelayTimer) { clearTimeout(fakeCallDelayTimer); fakeCallDelayTimer = null; }
  const overlay = document.getElementById('fake-call-overlay');
  const wasVisible = overlay && !overlay.classList.contains('hidden');
  if (wasVisible) {
    if (typeof window.endFakeCall === 'function') window.endFakeCall(silent);
    else { stopRingtone(); overlay.classList.add('hidden'); }
  } else {
    stopRingtone();
  }
}
window.cancelFakeCall = cancelFakeCall;

function endFakeCall(silent = false) {
  if (fakeCallDelayTimer) { clearTimeout(fakeCallDelayTimer); fakeCallDelayTimer = null; }
  stopRingtone();
  document.getElementById('fake-call-overlay').classList.add('hidden');
  if (!silent) showStatus('Call ended.', 'info');
}

document.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    const o = document.getElementById('fake-call-overlay');
    if (o && !o.classList.contains('hidden')) window.endFakeCall();
  }
});

window.isFakeCallActive = () => {
  const o = document.getElementById('fake-call-overlay');
  return !!(fakeCallDelayTimer || ringActive || (o && !o.classList.contains('hidden')));
};


/* ═══════════════════════════════════════════════════════════════
   [TRACKER] Live GPS + Time-Based Stationary Detection + Wake Lock
═══════════════════════════════════════════════════════════════ */
async function acquireTrackerWakeLock() {
  try {
    if (liveWatchId === null || !navigator.wakeLock || !navigator.wakeLock.request) return;
    const sentinel = await navigator.wakeLock.request('screen');
    if (liveWatchId === null) { sentinel.release().catch(() => {}); return; }
    if (trackerWakeLock && trackerWakeLock !== sentinel) trackerWakeLock.release().catch(() => {});
    trackerWakeLock = sentinel;
  } catch (e) {}
}

function releaseTrackerWakeLock() {
  if (trackerWakeLock) {
    try { trackerWakeLock.release().catch(() => {}); } catch (e) {}
    trackerWakeLock = null;
  }
}

function startLiveTracker() {
  getAudioContext();
  if (!navigator.geolocation) { showStatus('Geolocation not supported.', ''); return; }
  if (liveWatchId !== null) { showStatus('Live tracker is already running.', 'info', 3000); return; }

  document.getElementById('tracker-start-btn').classList.add('hidden');
  document.getElementById('tracker-stop-btn').classList.remove('hidden');
  document.getElementById('tracker-location-box').classList.remove('hidden');
  document.getElementById('tracker-status-pill').className = 'tracker-pill on';
  document.getElementById('tracker-status-text').textContent = 'Tracker is ACTIVE — updating live';
  document.getElementById('tracker-coords').textContent = 'Waiting for GPS...';
  document.getElementById('tracker-last-updated').textContent = '—';
  showStatus('Live tracker started!', 'success', 4000);
  playSuccessSound();

  stationaryAlerted = false;
  stationaryAnchor  = null;
  locationHistory   = [];
  lastTrackerUpdate = null;

  liveWatchId = navigator.geolocation.watchPosition(
    onTrackerLocationUpdate,
    (err) => showStatus('Location update failed: ' + err.message, '', 4000),
    { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 }
  );
  trackerDisplayTimer = setInterval(() => {
    updateTrackerTimeAgo();
    checkStationaryML();
  }, 1000);
  /* Periodic 30s fallback poll in case watchPosition goes quiet while stationary */
  trackerPollTimer = setInterval(() => {
    if (liveWatchId === null) return;
    if (!lastTrackerUpdate || Date.now() - lastTrackerUpdate >= 28000) {
      navigator.geolocation.getCurrentPosition(
        onTrackerLocationUpdate,
        () => {},
        { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 }
      );
    }
  }, 30000);
  acquireTrackerWakeLock();
}

function stopLiveTracker() {
  if (liveWatchId !== null) { navigator.geolocation.clearWatch(liveWatchId); liveWatchId = null; }
  clearInterval(trackerDisplayTimer); trackerDisplayTimer = null;
  clearInterval(trackerPollTimer); trackerPollTimer = null;
  lastTrackerUpdate = null;
  stationaryAnchor = null;
  stationaryAlerted = false;
  releaseTrackerWakeLock();

  document.getElementById('tracker-start-btn').classList.remove('hidden');
  document.getElementById('tracker-stop-btn').classList.add('hidden');
  document.getElementById('tracker-status-pill').className = 'tracker-pill off';
  document.getElementById('tracker-status-text').textContent = 'Tracker is OFF';
  document.getElementById('tracker-location-box').classList.add('hidden');
  const shareBtn = document.getElementById('tracker-share-btn');
  if (shareBtn) { shareBtn.style.display = ''; shareBtn.classList.add('hidden'); }
  document.getElementById('stationary-alert').classList.add('hidden');
  showStatus('Live tracker stopped.', 'info');
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && liveWatchId !== null) acquireTrackerWakeLock();
});
window.isLiveTrackerActive = () => liveWatchId !== null;

function onTrackerLocationUpdate(position) {
  const latNum = position.coords.latitude;
  const lngNum = position.coords.longitude;
  const lat  = latNum.toFixed(6);
  const lng  = lngNum.toFixed(6);
  const time = Date.now();
  currentLocation = { lat, lng };
  lastTrackerUpdate = time;
  const mapsLink = buildMapsLink(lat, lng);
  window._currentMapsLink = mapsLink;
  document.getElementById('tracker-coords').textContent       = `Lat: ${lat}  |  Long: ${lng}`;
  document.getElementById('tracker-maps-link').href            = mapsLink;
  document.getElementById('tracker-last-updated').textContent  = 'Just updated';
  const shareBtn = document.getElementById('tracker-share-btn');
  if (shareBtn) { shareBtn.style.display = ''; shareBtn.classList.remove('hidden'); }

  const pt = { lat: latNum, lng: lngNum, time };
  locationHistory.push(pt);
  const cutoff = time - 15 * 60 * 1000;
  locationHistory = locationHistory.filter(p => p.time >= cutoff).slice(-300);

  if (!stationaryAnchor || gpsDistanceMeters(stationaryAnchor, pt) >= 50) {
    stationaryAnchor = { lat: latNum, lng: lngNum, since: time };
  }
  checkStationaryML();
}

function updateTrackerTimeAgo() {
  if (!lastTrackerUpdate) return;
  const seconds = Math.floor((Date.now() - lastTrackerUpdate) / 1000);
  const text = seconds < 5 ? 'Just updated'
             : seconds < 60 ? `Updated ${seconds} sec ago`
             : `Updated ${Math.floor(seconds / 60)} min ago`;
  const el = document.getElementById('tracker-last-updated');
  if (el) el.textContent = text;
}

function shareTrackerLocation() {
  if (!currentLocation) { showStatus('No location yet.', ''); return; }
  const mapsLink = buildMapsLink(currentLocation.lat, currentLocation.lng);
  const text = `📍 Live Location Update\nI am currently here: ${mapsLink}\nThis is my real-time GPS location from SafeHer app.`;
  const primary = getPrimaryContact();
  const waTarget = primary ? formatForWhatsApp(primary.phone) : '';
  window.open(`https://wa.me/${waTarget}?text=${encodeURIComponent(text)}`, '_blank', 'noopener');
  playAlertChime();
  showStatus(primary ? `Opening WhatsApp for ${primary.name}...` : 'Opening WhatsApp...', 'success', 3000);
}

function checkStationaryML() {
  if (stationaryAlerted || !stationaryAnchor) return;
  const elapsedMs = Date.now() - stationaryAnchor.since;
  if (elapsedMs >= 5 * 60 * 1000) {
    const minutes = Math.max(5, Math.round(elapsedMs / 60000));
    stationaryAlerted = true;
    showStationaryAlert(minutes);
  }
}

function gpsDistanceMeters(p1, p2) {
  const R = 6371000;
  const dLat = (p2.lat - p1.lat) * Math.PI / 180;
  const dLng = (p2.lng - p1.lng) * Math.PI / 180;
  const a = Math.sin(dLat/2)*Math.sin(dLat/2)
          + Math.cos(p1.lat*Math.PI/180)*Math.cos(p2.lat*Math.PI/180)
          * Math.sin(dLng/2)*Math.sin(dLng/2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
}

function showStationaryAlert(minutes) {
  document.getElementById('stationary-alert-text').textContent = `You've been at the same location for ${minutes} minutes. Are you safe?`;
  document.getElementById('stationary-alert').classList.remove('hidden');
  playWarningBeep();
  showStatus(`ML: Stationary for ${minutes} min detected.`, '', 8000);
}

function dismissStationaryAlert() {
  document.getElementById('stationary-alert').classList.add('hidden');
  stationaryAlerted = false;
  if (stationaryAnchor) stationaryAnchor = { ...stationaryAnchor, since: Date.now() };
  playSuccessSound();
  showStatus('Glad you are safe! Monitoring resumed.', 'success');
}


/* ═══════════════════════════════════════════════════════════════
   [EVIDENCE] IndexedDB Persistence + Photo + 10-sec quick audio
═══════════════════════════════════════════════════════════════ */
const SafeHerEvidence = (function () {
  const DB_NAME = 'safeher_evidence_v1', DB_VER = 1;
  const MAX_AUDIO = 20, MAX_PHOTOS = 30;
  let dbPromise = null;
  const renderedPhotoIds = new Set();

  function openDB() {
    if (dbPromise) return dbPromise;
    if (typeof indexedDB === 'undefined') return Promise.resolve(null);
    dbPromise = new Promise(resolve => {
      try {
        const req = indexedDB.open(DB_NAME, DB_VER);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains('audio')) db.createObjectStore('audio', { keyPath: 'id' });
          if (!db.objectStoreNames.contains('photos')) db.createObjectStore('photos', { keyPath: 'id' });
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch (e) { resolve(null); }
    });
    return dbPromise;
  }

  async function putTrim(storeName, record, maxItems) {
    const db = await openDB();
    if (!db) return;
    await new Promise(resolve => {
      try {
        const tx = db.transaction(storeName, 'readwrite');
        const store = tx.objectStore(storeName);
        store.put(record);
        const allReq = store.getAllKeys();
        allReq.onsuccess = () => {
          const keys = (allReq.result || []).slice().sort((a, b) => Number(b) - Number(a));
          keys.slice(maxItems).forEach(k => { try { store.delete(k); } catch (e) {} });
        };
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch (e) { resolve(); }
    });
  }

  async function saveAudio(rec) {
    if (!rec || !rec.blob) return;
    await putTrim('audio', {
      id: rec.id,
      name: rec.name,
      blob: rec.blob,
      mime: rec.blob.type || 'audio/webm',
      durationSec: rec.durationSec,
      createdAt: rec.createdAt,
    }, MAX_AUDIO);
  }

  async function deleteAudio(id) {
    const db = await openDB();
    if (!db) return;
    await new Promise(resolve => {
      try {
        const tx = db.transaction('audio', 'readwrite');
        tx.objectStore('audio').delete(id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch (e) { resolve(); }
    });
  }

  async function loadAll(storeName) {
    const db = await openDB();
    if (!db) return [];
    return new Promise(resolve => {
      try {
        const tx = db.transaction(storeName, 'readonly');
        const req = tx.objectStore(storeName).getAll();
        req.onsuccess = () => resolve((req.result || []).sort((a, b) => Number(b.id) - Number(a.id)));
        req.onerror = () => resolve([]);
      } catch (e) { resolve([]); }
    });
  }

  function addPhotoToUI(photo, persist = true) {
    if (!photo || !photo.dataUrl) return;
    const gallery = document.getElementById('evidence-photo-gallery');
    const photoEl = document.getElementById('evidence-photo');
    const photoDiv = document.getElementById('photo-result');
    const downloadEl = document.getElementById('photo-download');
    const tsEl = document.getElementById('photo-timestamp');
    const resultsDiv = document.getElementById('evidence-results');
    const pid = photo.id || Date.now();
    if (renderedPhotoIds.has(pid)) return;
    renderedPhotoIds.add(pid);

    if (gallery) {
      const idx = gallery.children.length + 1;
      const item = document.createElement('div');
      item.className = 'evidence-photo-item';
      item.dataset.photoId = String(pid);
      const image = document.createElement('img');
      image.className = 'evidence-photo';
      image.src = photo.dataUrl;
      image.alt = `${photo.side === 'front' ? 'Front' : 'Back'} camera photo ${idx}`;
      const link = document.createElement('a');
      link.className = 'evidence-action-btn';
      link.href = photo.dataUrl;
      link.download = photo.name || `safeher-evidence-${idx}.jpg`;
      link.textContent = `Save photo ${idx}`;
      item.append(image, link);
      gallery.appendChild(item);
    }
    if (photoEl) { photoEl.src = photo.dataUrl; photoEl.classList.add('hidden'); }
    if (downloadEl) { downloadEl.href = photo.dataUrl; downloadEl.download = photo.name || 'safeher-evidence.jpg'; }
    if (tsEl) tsEl.textContent = photo.createdAt || new Date().toLocaleString('en-IN');
    if (photoDiv) photoDiv.classList.remove('hidden');
    if (resultsDiv) resultsDiv.classList.remove('hidden');

    if (persist) {
      putTrim('photos', {
        id: pid,
        name: photo.name || `safeher-evidence-${pid}.jpg`,
        dataUrl: photo.dataUrl,
        side: photo.side || 'back',
        createdAt: photo.createdAt || new Date().toLocaleString('en-IN'),
      }, MAX_PHOTOS);
    }
  }

  async function hydrate() {
    try {
      const [audios, photos] = await Promise.all([loadAll('audio'), loadAll('photos')]);
      if (audios.length) {
        const existingIds = new Set(savedRecordings.map(r => r.id));
        audios.forEach(a => {
          if (!a || !a.blob || existingIds.has(a.id)) return;
          savedRecordings.push({
            id: a.id,
            name: a.name,
            url: URL.createObjectURL(a.blob),
            blob: a.blob,
            durationSec: a.durationSec || 1,
            createdAt: a.createdAt || '',
          });
        });
        savedRecordings.sort((a, b) => Number(b.id) - Number(a.id));
        renderRecordings();
      }
      if (photos.length) {
        photos.slice().reverse().forEach(p => addPhotoToUI(p, false));
      }
    } catch (e) { console.warn('Evidence hydrate skipped:', e); }
  }

  async function clearAll() {
    renderedPhotoIds.clear();
    savedRecordings.forEach(r => { try { URL.revokeObjectURL(r.url); } catch (e) {} });
    savedRecordings = [];
    if (quickAudioUrl) { try { URL.revokeObjectURL(quickAudioUrl); } catch (e) {} quickAudioUrl = null; }
    const db = await openDB();
    if (!db) return;
    await new Promise(resolve => {
      try {
        const tx = db.transaction(['audio', 'photos'], 'readwrite');
        tx.objectStore('audio').clear();
        tx.objectStore('photos').clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch (e) { resolve(); }
    });
  }

  return { saveAudio, deleteAudio, addPhotoToUI, hydrate, clearAll };
})();
window.SafeHerEvidence = SafeHerEvidence;

function pickSupportedAudioMime() {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') return '';
  const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
  for (const m of candidates) {
    try { if (MediaRecorder.isTypeSupported(m)) return m; } catch (e) {}
  }
  return '';
}

function extForAudioMime(mime) {
  const m = String(mime || '').toLowerCase();
  if (m.includes('mp4') || m.includes('aac')) return 'm4a';
  if (m.includes('ogg')) return 'ogg';
  return 'webm';
}

function isMobileDevice() {
  try { if (navigator.userAgentData && navigator.userAgentData.mobile === true) return true; } catch (e) {}
  try { return !!(window.matchMedia && matchMedia('(pointer: coarse)').matches && (navigator.maxTouchPoints > 0 || 'ontouchstart' in window)); } catch (e) { return false; }
}

function loadAutoEvidencePref() {
  let enabled = false;
  try { enabled = localStorage.getItem('safeher_auto_evidence') === '1'; } catch (e) {}
  autoEvidenceEnabled = enabled;
  const toggle = document.getElementById('evidence-auto-toggle');
  const label = document.getElementById('evidence-auto-label');
  if (toggle) toggle.checked = enabled;
  if (label) label.textContent = `Auto-capture on SOS: ${enabled ? 'ON' : 'OFF'}`;
}

function toggleAutoEvidence(enabled) {
  autoEvidenceEnabled = !!enabled;
  try { localStorage.setItem('safeher_auto_evidence', autoEvidenceEnabled ? '1' : '0'); } catch (e) {}
  const label = document.getElementById('evidence-auto-label');
  if (label) label.textContent = `Auto-capture on SOS: ${autoEvidenceEnabled ? 'ON' : 'OFF'}`;
  showStatus(autoEvidenceEnabled
    ? 'Auto-evidence ON — photo + audio captured on SOS.'
    : 'Auto-evidence OFF.', autoEvidenceEnabled ? 'success' : 'info', 3000);
}

async function captureEvidenceManual() {
  getAudioContext();
  if (manualCaptureBusy) { showStatus('Evidence capture is already running…', 'info', 3000); return; }
  manualCaptureBusy = true;
  const st = document.getElementById('evidence-state');
  showStatus('Capturing evidence...', 'info', 6000);
  window.setState?.(st, 'loading', 'Capturing photos and 10 seconds of audio…');
  try {
    const res = await captureEvidenceAuto();
    const gotPhoto = res && res.photos > 0;
    const gotAudio = res && res.audio === true;
    if (gotPhoto || gotAudio) {
      st?.replaceChildren();
    } else {
      window.setState?.(st, 'error', 'Nothing was captured. Allow camera and microphone in your browser settings, then try again.', captureEvidenceManual);
    }
  } finally {
    manualCaptureBusy = false;
  }
}

async function captureEvidenceAuto() {
  const [photoRes, audioRes] = await Promise.allSettled([capturePhotoSequence(), recordAudio(10)]);
  return {
    photos: photoRes.status === 'fulfilled' ? Number(photoRes.value || 0) : 0,
    audio: audioRes.status === 'fulfilled' ? !!audioRes.value : false,
  };
}

async function capturePhoto() {
  return capturePhotoSequence();
}

async function waitForVideoFrame(videoEl, timeoutMs = 1800) {
  if (videoEl.readyState >= 2 && videoEl.videoWidth > 0) return true;
  await new Promise(resolve => {
    let settled = false;
    const done = () => { if (!settled) { settled = true; videoEl.removeEventListener('loadeddata', done); resolve(); } };
    videoEl.addEventListener('loadeddata', done, { once: true });
    setTimeout(done, timeoutMs);
  });
  try { await videoEl.play(); } catch (e) {}
  return videoEl.readyState >= 2 && videoEl.videoWidth > 0;
}

async function capturePhotoSequence() {
  const videoEl = document.getElementById('evidence-video');
  const photos = [];
  let permDeniedErr = false;
  let activeStream = null;
  const stopActive = () => {
    if (activeStream) { activeStream.getTracks().forEach(t => { try { t.stop(); } catch (e) {} }); activeStream = null; }
    if (videoEl) { videoEl.srcObject = null; videoEl.classList.add('hidden'); }
  };

  try {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('camera-unavailable');
    const plans = isMobileDevice()
      ? [{ facingMode: 'environment', shots: 3, side: 'back' }, { facingMode: 'user', shots: 3, side: 'front' }]
      : [{ facingMode: null, shots: 3, side: 'front' }];

    for (const plan of plans) {
      let stream = null;
      try {
        const videoConstraint = plan.facingMode
          ? { facingMode: { ideal: plan.facingMode }, width: { ideal: 640 }, height: { ideal: 480 } }
          : { width: { ideal: 640 }, height: { ideal: 480 } };
        stream = await navigator.mediaDevices.getUserMedia({ video: videoConstraint });
      } catch (e) {
        if (e && /^(NotAllowedError|SecurityError|PermissionDeniedError)$/.test(e.name || '')) {
          permDeniedErr = true;
          break;
        }
        continue;
      }
      activeStream = stream;
      videoEl.srcObject = stream;
      videoEl.classList.remove('hidden');
      const ready = await waitForVideoFrame(videoEl, 1800);
      if (ready) {
        await new Promise(r => setTimeout(r, 450)); /* let auto-exposure settle */
        let detectedSide = plan.side;
        try {
          const fm = stream.getVideoTracks()[0]?.getSettings?.().facingMode;
          if (fm === 'environment') detectedSide = 'back';
          else if (fm === 'user') detectedSide = 'front';
        } catch (e) {}
        for (let s = 0; s < plan.shots; s++) {
          if (s > 0) await new Promise(r => setTimeout(r, 450));
          if (videoEl.readyState < 2 || !videoEl.videoWidth) continue;
          const canvas = document.createElement('canvas');
          canvas.width = videoEl.videoWidth || 640;
          canvas.height = videoEl.videoHeight || 480;
          canvas.getContext('2d').drawImage(videoEl, 0, 0, canvas.width, canvas.height);
          photos.push({ dataUrl: canvas.toDataURL('image/jpeg', 0.8), side: detectedSide });
        }
      }
      stopActive();
    }

    if (photos.length) {
      const createdAt = new Date().toLocaleString('en-IN');
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      photos.forEach((photo, index) => {
        SafeHerEvidence.addPhotoToUI({
          id: Date.now() + index,
          name: `safeher-evidence-${stamp}-${index + 1}-${photo.side}.jpg`,
          dataUrl: photo.dataUrl,
          side: photo.side,
          createdAt,
        }, true);
      });
      playSuccessSound();
      showStatus(`${photos.length} evidence photo${photos.length === 1 ? '' : 's'} captured and saved.`, 'success', 5000);
      return photos.length;
    }

    showStatus(permDeniedErr ? 'Camera access denied. Allow camera in browser settings.' : 'No working camera found.', '', 5000);
    return 0;
  } catch (err) {
    stopActive();
    console.warn('Photo sequence failed:', err);
    const denied = err && /^(NotAllowedError|SecurityError|PermissionDeniedError)$/.test(err.name || '');
    showStatus(denied ? 'Camera access denied.' : 'Camera unavailable.', '', 5000);
    return 0;
  } finally {
    stopActive();
  }
}

async function recordAudio(seconds = 10) {
  const audioEl = document.getElementById('evidence-audio');
  const audioDiv = document.getElementById('audio-result');
  const downloadEl = document.getElementById('audio-download');
  const tsEl = document.getElementById('audio-timestamp');
  const resultsDiv = document.getElementById('evidence-results');
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof MediaRecorder === 'undefined') {
    showStatus('Audio recording is not supported in this browser.', '', 5000);
    return false;
  }
  let stream = null;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    const mime = pickSupportedAudioMime();
    const recorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
    const chunks = [];
    const startedAt = Date.now();
    let stopTimer = null;

    return await new Promise(resolve => {
      let finished = false;
      const done = ok => {
        if (finished) return;
        finished = true;
        if (stopTimer) clearTimeout(stopTimer);
        if (stream) stream.getTracks().forEach(t => { try { t.stop(); } catch (e) {} });
        resolve(ok);
      };

      recorder.ondataavailable = e => { if (e.data && e.data.size > 0) chunks.push(e.data); };
      recorder.onerror = () => done(false);
      recorder.onstop = () => {
        const finalMime = recorder.mimeType || mime || 'audio/webm';
        const blob = new Blob(chunks, { type: finalMime });
        if (!blob.size) { done(false); return; }
        const ext = extForAudioMime(finalMime);
        const dt = new Date();
        const fileName = `safeher-evidence-audio-${dt.toISOString().replace(/[:.]/g, '-').slice(0, 19)}.${ext}`;
        if (quickAudioUrl) { try { URL.revokeObjectURL(quickAudioUrl); } catch (e) {} }
        quickAudioUrl = URL.createObjectURL(blob);
        if (audioEl) audioEl.src = quickAudioUrl;
        if (downloadEl) { downloadEl.href = quickAudioUrl; downloadEl.download = fileName; }
        if (tsEl) tsEl.textContent = dt.toLocaleString('en-IN');
        if (audioDiv) audioDiv.classList.remove('hidden');
        if (resultsDiv) resultsDiv.classList.remove('hidden');

        /* Also persist in IndexedDB & savedRecordings list so evidence survives reloads */
        const recItem = {
          id: Date.now(),
          name: fileName,
          url: URL.createObjectURL(blob),
          blob,
          durationSec: Math.max(1, Math.round((Date.now() - startedAt) / 1000)),
          createdAt: dt.toLocaleString('en-IN'),
        };
        savedRecordings.unshift(recItem);
        if (savedRecordings.length > 20) {
          const old = savedRecordings.pop();
          try { URL.revokeObjectURL(old.url); } catch (e) {}
          SafeHerEvidence.deleteAudio(old.id);
        }
        SafeHerEvidence.saveAudio(recItem);
        renderRecordings();
        showStatus('Audio recorded and saved!', 'success', 4000);
        done(true);
      };

      stream.getAudioTracks().forEach(track => {
        track.addEventListener('ended', () => {
          if (recorder.state === 'recording') { try { recorder.stop(); } catch (e) { done(false); } }
        }, { once: true });
      });

      recorder.start(1000);
      showStatus(`Recording audio for ${seconds} seconds...`, 'info', seconds * 1000);
      stopTimer = setTimeout(() => {
        if (recorder.state === 'recording') { try { recorder.stop(); } catch (e) { done(false); } }
      }, seconds * 1000);
    });
  } catch (err) {
    if (stream) stream.getTracks().forEach(t => { try { t.stop(); } catch (e) {} });
    console.warn('Audio recording failed:', err);
    const denied = err && /^(NotAllowedError|SecurityError|PermissionDeniedError)$/.test(err.name || '');
    showStatus(denied ? 'Microphone access denied.' : 'Microphone unavailable.', '', 5000);
    return false;
  }
}


/* ═══════════════════════════════════════════════════════════════
   [AUDIOREC] Long-form Audio Evidence Recorder (IndexedDB-backed)
   ─────────────────────────────────────────────────────────────
   Records continuously for the chosen duration (30s/1m/5m/10m).
   Live volume meter, MM:SS countdown, Wake Lock, OS-interruption
   safety, and IndexedDB persistence across page reloads.
═══════════════════════════════════════════════════════════════ */

function wireAudioDurationChips() {
  document.querySelectorAll('#audio-duration-chips .duration-chip').forEach(chip => {
    chip.addEventListener('click', () => {
      if (longRec.recorder || longRec.starting) return; // ignore changes mid-recording
      document.querySelectorAll('#audio-duration-chips .duration-chip').forEach(c => c.classList.remove('active'));
      chip.classList.add('active');
      longRec.durationSec = parseInt(chip.dataset.secs, 10);
    });
  });
}

async function acquireRecWakeLock() {
  try {
    if (!longRec.recorder || !navigator.wakeLock || !navigator.wakeLock.request) return;
    const sentinel = await navigator.wakeLock.request('screen');
    if (!longRec.recorder) { sentinel.release().catch(() => {}); return; }
    if (longRec.wakeLock && longRec.wakeLock !== sentinel) longRec.wakeLock.release().catch(() => {});
    longRec.wakeLock = sentinel;
  } catch (e) {}
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && longRec.recorder) acquireRecWakeLock();
});

async function startAudioRecording() {
  getAudioContext();
  if (longRec.recorder || longRec.starting) { showStatus('A recording is already in progress.', '', 3000); return; }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof MediaRecorder === 'undefined') {
    showStatus('Audio recording is not supported in this browser.', '', 6000);
    return;
  }
  longRec.starting = true;

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true }
    });
    if (!longRec.starting) { stream.getTracks().forEach(t => t.stop()); return; }
    longRec.stream = stream;
    longRec.chunks = [];

    const mime = pickSupportedAudioMime();
    const recorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
    longRec.recorder = recorder;
    longRec.starting = false;

    recorder.ondataavailable = e => { if (e.data && e.data.size > 0) longRec.chunks.push(e.data); };
    recorder.onstop = handleLongRecStop;
    recorder.onerror = () => {
      showStatus('Recording interrupted. Saving what was captured…', '', 5000);
      stopAudioRecording();
    };

    /* If OS interrupts microphone (e.g., incoming phone call), stop gracefully and preserve captured audio */
    stream.getAudioTracks().forEach(track => {
      track.addEventListener('ended', () => {
        if (longRec.recorder && longRec.recorder.state === 'recording') stopAudioRecording();
      }, { once: true });
    });

    recorder.start(1000); // request data every 1s
    longRec.startedAt = Date.now();
    acquireRecWakeLock();

    setupVolumeMeter(stream);

    document.getElementById('audio-rec-status').classList.remove('hidden');
    document.getElementById('audio-rec-start-btn').classList.add('hidden');
    document.getElementById('audio-rec-stop-btn').classList.remove('hidden');
    updateRecTimer();
    longRec.tickTimer = setInterval(updateRecTimer, 250);

    longRec.endTimer = setTimeout(() => {
      if (longRec.recorder && longRec.recorder.state === 'recording') stopAudioRecording();
    }, longRec.durationSec * 1000);

    playAlertChime();
    showStatus(`Recording started — ${formatTime(longRec.durationSec)} total.`, 'info', 4000);

  } catch (err) {
    console.warn('Audio rec failed:', err);
    const denied = err && /^(NotAllowedError|SecurityError|PermissionDeniedError)$/.test(err.name || '');
    showStatus(denied ? 'Mic permission denied. Allow microphone access in browser.' : 'Could not start microphone.', '', 6000);
    cleanupRecResources();
  }
}

function stopAudioRecording() {
  longRec.starting = false;
  if (!longRec.recorder) return;
  try {
    if (longRec.recorder.state !== 'inactive') longRec.recorder.stop();
    else cleanupRecResources();
  } catch (e) { console.warn(e); cleanupRecResources(); }
}

function handleLongRecStop() {
  const mime = (longRec.recorder && longRec.recorder.mimeType) || 'audio/webm';
  const blob = new Blob(longRec.chunks, { type: mime });
  const actualSec = Math.max(1, Math.min(longRec.durationSec, Math.round((Date.now() - longRec.startedAt) / 1000)));
  if (!blob.size) {
    cleanupRecResources();
    showStatus('No audio was captured.', '', 4000);
    return;
  }
  const url = URL.createObjectURL(blob);
  const ext = extForAudioMime(mime);
  const dt = new Date();
  const fileName = `safeher-audio-${dt.toISOString().replace(/[:.]/g, '-').slice(0,19)}.${ext}`;

  const rec = {
    id: Date.now(), name: fileName, url, blob,
    durationSec: actualSec, createdAt: dt.toLocaleString('en-IN'),
  };
  savedRecordings.unshift(rec);
  if (savedRecordings.length > 20) {
    const old = savedRecordings.pop();
    try { URL.revokeObjectURL(old.url); } catch (e) {}
    SafeHerEvidence.deleteAudio(old.id);
  }
  SafeHerEvidence.saveAudio(rec);
  renderRecordings();
  playSuccessSound();
  showStatus(`Saved ${formatTime(actualSec)} of audio to this device.`, 'success', 5000);
  cleanupRecResources();
}

function cleanupRecResources() {
  longRec.starting = false;
  if (longRec.stream)    longRec.stream.getTracks().forEach(t => { try { t.stop(); } catch (e) {} });
  if (longRec.endTimer)  clearTimeout(longRec.endTimer);
  if (longRec.tickTimer) clearInterval(longRec.tickTimer);
  if (longRec.meterRAF)  cancelAnimationFrame(longRec.meterRAF);
  if (longRec.audioCtx)  { try { longRec.audioCtx.close(); } catch(e){} }
  if (longRec.wakeLock)  { try { longRec.wakeLock.release().catch(() => {}); } catch (e) {} }
  longRec.recorder = null; longRec.stream = null;
  longRec.audioCtx = null; longRec.analyser = null;
  longRec.wakeLock = null;
  longRec.endTimer = null; longRec.tickTimer = null; longRec.meterRAF = null;

  document.getElementById('audio-rec-status').classList.add('hidden');
  document.getElementById('audio-rec-start-btn').classList.remove('hidden');
  document.getElementById('audio-rec-stop-btn').classList.add('hidden');

  document.querySelectorAll('#audio-vol-meter span').forEach(s => {
    s.style.height = '4px';
    s.classList.remove('active', 'warn', 'peak');
  });
}

function setupVolumeMeter(stream) {
  try {
    const ac = new (window.AudioContext || window.webkitAudioContext)();
    const source = ac.createMediaStreamSource(stream);
    const analyser = ac.createAnalyser();
    analyser.fftSize = 256;
    source.connect(analyser);
    longRec.audioCtx = ac;
    longRec.analyser = analyser;

    const data = new Uint8Array(analyser.frequencyBinCount);
    const bars = document.querySelectorAll('#audio-vol-meter span');

    function tick() {
      if (!longRec.analyser) return;
      analyser.getByteFrequencyData(data);
      const step = Math.max(1, Math.floor(data.length / bars.length / 2));
      bars.forEach((bar, i) => {
        const v = data[2 + i * step] / 255; /* each bar follows its own frequency band */
        bar.style.height = (4 + Math.round(Math.min(1, v * 1.6) * 28)) + 'px';
        bar.classList.toggle('active', v > 0.08);
      });
      longRec.meterRAF = requestAnimationFrame(tick);
    }
    tick();
  } catch (e) { console.warn('Vol meter setup failed:', e); }
}

function updateRecTimer() {
  const elapsed = Math.min(longRec.durationSec, Math.max(0, Math.floor((Date.now() - longRec.startedAt) / 1000)));
  document.getElementById('audio-rec-timer').textContent =
    `${formatTime(elapsed)} / ${formatTime(longRec.durationSec)}`;
}

function renderRecordings() {
  const listEl = document.getElementById('audio-rec-list');
  if (!listEl) return;
  if (savedRecordings.length === 0) {
    listEl.innerHTML = '<p class="empty-list-msg"><strong>No recordings yet.</strong><span>Pick a duration, then tap Start Recording.</span></p>';
    return;
  }
  listEl.innerHTML = savedRecordings.map(r => `
    <article class="recording-item">
      <header class="recording-meta">
        <span class="recording-name">${formatTime(r.durationSec)} clip</span>
        <time class="recording-time">${escapeHtml(r.createdAt)}</time>
      </header>
      <audio controls preload="metadata" src="${r.url}"></audio>
      <div class="recording-actions">
        <a class="rec-action-btn" href="${r.url}" download="${escapeHtml(r.name)}">Download</a>
        <button type="button" class="rec-action-btn" onclick="shareRecordingViaWhatsApp(${r.id})">Share Note</button>
        <button type="button" class="rec-action-btn del" onclick="deleteRecording(${r.id})">Delete</button>
      </div>
    </article>
  `).join('');
}

async function shareRecordingViaWhatsApp(id) {
  const r = savedRecordings.find(x => x.id === id);
  if (!r) return;
  const noteText = `🎙️ SafeHer audio recording from ${r.createdAt} (${formatTime(r.durationSec)} long).`;
  if (r.blob && typeof File === 'function' && navigator.share && navigator.canShare) {
    try {
      const file = new File([r.blob], r.name, { type: r.blob.type || 'audio/webm' });
      if (navigator.canShare({ files: [file] })) {
        await navigator.share({ title: 'SafeHer Audio Evidence', text: noteText, files: [file] });
        showStatus('Shared audio recording.', 'success', 4000);
        return;
      }
    } catch (e) {
      if (e && e.name === 'AbortError') return;
    }
  }
  const msg = encodeURIComponent(noteText + '\nI\'ll share the file with you separately.');
  window.open(`https://wa.me/?text=${msg}`, '_blank');
  showStatus('Tip: download the recording and attach it manually in WhatsApp.', 'info', 6000);
}

function deleteRecording(id) {
  const idx = savedRecordings.findIndex(x => x.id === id);
  if (idx === -1) return;
  if (!confirm('Delete this recording? This cannot be undone.')) return;
  try { URL.revokeObjectURL(savedRecordings[idx].url); } catch (e) {}
  savedRecordings.splice(idx, 1);
  SafeHerEvidence.deleteAudio(id);
  renderRecordings();
  showStatus('Recording deleted.', 'info');
}


/* ═══════════════════════════════════════════════════════════════
   [INCIDENTS] Log + Printable Report
═══════════════════════════════════════════════════════════════ */
function getIncidents() {
  try {
    const raw = JSON.parse(localStorage.getItem('safeher_incidents') || '[]');
    return Array.isArray(raw) ? raw.filter(Boolean) : [];
  } catch (e) { return []; }
}
function saveIncidents(l) { try { localStorage.setItem('safeher_incidents', JSON.stringify(l)); } catch (e) {} }

function logIncident(lat, lng, notes = '') {
  const incidents = getIncidents();
  const now = new Date();
  const id = Date.now();
  const incident = {
    id,
    isoTime: now.toISOString(),
    date: now.toLocaleDateString('en-IN', { day:'2-digit', month:'short', year:'numeric' }),
    time: now.toLocaleTimeString('en-IN', { hour:'2-digit', minute:'2-digit', second:'2-digit' }),
    lat: lat || 'Unavailable',
    lng: lng || 'Unavailable',
    mapsLink: lat ? buildMapsLink(lat, lng) : null,
    notes,
  };
  incidents.unshift(incident);
  if (incidents.length > 30) incidents.pop();
  saveIncidents(incidents);
  renderIncidents();
  return id;
}

function renderIncidents() {
  const incidents = getIncidents();
  const listEl = document.getElementById('incident-list');
  if (!listEl) return;
  if (incidents.length === 0) {
    listEl.innerHTML = '<p class="muted-text">No incidents recorded yet. SOS triggers are saved here automatically.</p>';
    return;
  }
  listEl.innerHTML = incidents.map((inc, index) => `
    <div class="incident-item">
      <div class="incident-header">
        <span class="incident-number">INCIDENT #${incidents.length - index}</span>
        <span class="incident-datetime">${escapeHtml(inc.date)} · ${escapeHtml(inc.time)}</span>
      </div>
      ${inc.mapsLink
        ? `<a href="${escapeHtml(inc.mapsLink)}" target="_blank" rel="noopener" class="incident-location">${escapeHtml(inc.lat)}, ${escapeHtml(inc.lng)} ↗</a>`
        : `<span class="incident-notes">Location unavailable</span>`}
      <span class="incident-notes">${escapeHtml(inc.notes || '')}</span>
    </div>`).join('');
}

function clearIncidents() {
  if (!confirm('Are you sure you want to delete all incident records? This cannot be undone.')) return;
  try { localStorage.removeItem('safeher_incidents'); } catch (e) {}
  renderIncidents();
  showStatus('All incident records cleared.', 'info');
}

function generateReport() {
  const incidents = getIncidents();
  if (incidents.length === 0) { showStatus('No incidents to report yet.', '', 4000); return; }
  const contacts = getContacts();
  const primary = getPrimaryContact();
  const primaryName = primary ? primary.name : 'Not set';
  const primaryPhone = primary ? (primary.phone.length === 10 ? primary.phone : '+' + primary.phone) : 'Not set';
  const reportDate = new Date().toLocaleDateString('en-IN', { day:'2-digit', month:'long', year:'numeric' });
  const reportTime = new Date().toLocaleTimeString('en-IN');

  const reportHTML = `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><title>SafeHer — Incident Report</title>
  <style>
    *{margin:0;padding:0;box-sizing:border-box}
    body{font-family:Arial,'Noto Sans Devanagari',Mangal,sans-serif;color:#111;background:#fff;padding:40px}
    .report-header{border-bottom:3px solid #c00;padding-bottom:20px;margin-bottom:28px}
    .report-title{font-size:28px;font-weight:900;color:#c00;letter-spacing:2px}
    .report-sub{font-size:13px;color:#555;margin-top:4px}
    .report-meta{display:flex;gap:32px;margin-bottom:28px;flex-wrap:wrap}
    .meta-item label{font-size:11px;color:#888;text-transform:uppercase;letter-spacing:1px;display:block}
    .meta-item span{font-size:14px;font-weight:600}
    .section-title{font-size:16px;font-weight:700;color:#c00;border-bottom:1px solid #eee;padding-bottom:6px;margin-bottom:14px;text-transform:uppercase;letter-spacing:1px}
    .incident-block{border:1px solid #ddd;border-radius:8px;padding:16px 20px;margin-bottom:14px;page-break-inside:avoid}
    .inc-number{font-size:18px;font-weight:800;color:#c00}
    .inc-detail{font-size:13px;color:#333;margin-top:5px;line-height:1.7}
    .inc-detail strong{color:#000}
    .maps-link{color:#1a73e8;font-size:12px}
    .disclaimer{margin-top:40px;padding:16px;background:#fff8f8;border:1px solid #fcc;border-radius:6px;font-size:12px;color:#666;line-height:1.6}
    .footer{margin-top:30px;text-align:center;font-size:11px;color:#999;border-top:1px solid #eee;padding-top:14px}
    @media print{body{padding:20px}}
  </style></head><body>
    <div class="report-header">
      <div class="report-title">SAFEHER — INCIDENT REPORT</div>
      <div class="report-sub">Women Safety Application — Auto-generated Report</div>
    </div>
    <div class="report-meta">
      <div class="meta-item"><label>Report Date</label><span>${escapeHtml(reportDate)}</span></div>
      <div class="meta-item"><label>Report Time</label><span>${escapeHtml(reportTime)}</span></div>
      <div class="meta-item"><label>Primary Emergency Contact</label><span>${escapeHtml(primaryName)}</span></div>
      <div class="meta-item"><label>Emergency Contact Phone</label><span>${escapeHtml(primaryPhone)}</span></div>
      <div class="meta-item"><label>Total Incidents</label><span>${incidents.length}</span></div>
    </div>
    ${contacts.length > 1 ? `<div class="section-title">All Saved Emergency Contacts</div><div class="incident-block"><div class="inc-detail">${contacts.map(c => `<strong>${escapeHtml(c.name)}${c.isPrimary ? ' (Primary)' : ''}:</strong> ${escapeHtml(c.phone.length === 10 ? c.phone : '+' + c.phone)}`).join('<br/>')}</div></div>` : ''}
    <div class="section-title">Incident Records</div>
    ${incidents.map((inc, i) => `
      <div class="incident-block">
        <div class="inc-number">INCIDENT #${incidents.length - i}</div>
        <div class="inc-detail">
          <strong>Date:</strong> ${escapeHtml(inc.date)} &nbsp;&nbsp; <strong>Time:</strong> ${escapeHtml(inc.time)}<br/>
          <strong>Location:</strong> ${inc.lat !== 'Unavailable' ? `Lat ${escapeHtml(inc.lat)}, Long ${escapeHtml(inc.lng)}` : 'Location was unavailable at time of incident'}<br/>
          ${inc.mapsLink ? `<strong>Maps Link:</strong> <a href="${escapeHtml(inc.mapsLink)}" class="maps-link">${escapeHtml(inc.mapsLink)}</a><br/>` : ''}
          <strong>Notes:</strong> ${escapeHtml(inc.notes || 'SOS triggered')}
        </div>
      </div>`).join('')}
    <div class="disclaimer">
      <strong>Disclaimer:</strong> This report was automatically generated by the SafeHer Women Safety Application. All incident data was recorded at the time of the SOS trigger using GPS coordinates from the device. This report can be used as supporting evidence. Please contact your local police station for formal complaint registration.
      Emergency helpline: <strong>112</strong> (Police) | <strong>181</strong> (Women Helpline)
    </div>
    <div class="footer">Generated by SafeHer App · ${escapeHtml(reportDate)} ${escapeHtml(reportTime)} · For official use as supporting evidence</div>
  </body></html>`;

  /* Try new tab first; if popup-blocked (common on mobile/PWA), print via hidden iframe or download file */
  let win = null;
  try { win = window.open('', '_blank'); } catch (e) { win = null; }
  if (win && win.document) {
    try {
      win.document.open();
      win.document.write(reportHTML);
      win.document.close();
      setTimeout(() => { try { win.focus(); win.print(); } catch (e) {} }, 600);
      showStatus('Report opened! Use Print / Save as PDF.', 'success', 6000);
      return;
    } catch (e) {}
  }

  try {
    const iframe = document.createElement('iframe');
    iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
    iframe.srcdoc = reportHTML;
    document.body.appendChild(iframe);
    iframe.onload = () => {
      setTimeout(() => {
        try { iframe.contentWindow.focus(); iframe.contentWindow.print(); } catch (e) { downloadReportFallback(reportHTML); }
        setTimeout(() => iframe.remove(), 5000);
      }, 300);
    };
    showStatus('Opening print dialog for your report…', 'success', 6000);
  } catch (e) {
    downloadReportFallback(reportHTML);
  }
}

function downloadReportFallback(reportHTML) {
  const blob = new Blob([reportHTML], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `safeher-incident-report-${new Date().toISOString().slice(0, 10)}.html`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  showStatus('Incident report downloaded as an HTML file.', 'success', 6000);
}


/* ═══════════════════════════════════════════════════════════════
   [TRANSLATOR] Listen → Transcribe → Translate
   ─────────────────────────────────────────────────────────────
   FIXES vs the old voice-activation code that didn't work:
   • continuous = false   → restart manually on every onend
   • setTimeout(restart, 250) avoids race-condition InvalidStateError
   • Handles ALL onerror types (no-speech, aborted, network, …)
   • State machine: wantToListen vs isListening — never start twice
   • Visible state pill so you ALWAYS know what the mic is doing
   • onspeechstart fires the "speaking" pill — proves mic is alive
   • Translation via MyMemory (free, no API key, online only)
═══════════════════════════════════════════════════════════════ */

const LANGUAGES = [
  { code: 'en-IN', name: 'English (India)', short: 'en' },
  { code: 'en-US', name: 'English (US)',    short: 'en' },
  { code: 'hi-IN', name: 'Hindi',           short: 'hi' },
  { code: 'bn-IN', name: 'Bengali',         short: 'bn' },
  { code: 'ta-IN', name: 'Tamil',           short: 'ta' },
  { code: 'te-IN', name: 'Telugu',          short: 'te' },
  { code: 'mr-IN', name: 'Marathi',         short: 'mr' },
  { code: 'gu-IN', name: 'Gujarati',        short: 'gu' },
  { code: 'kn-IN', name: 'Kannada',         short: 'kn' },
  { code: 'ml-IN', name: 'Malayalam',       short: 'ml' },
  { code: 'pa-IN', name: 'Punjabi',         short: 'pa' },
  { code: 'ur-IN', name: 'Urdu',            short: 'ur' },
  { code: 'es-ES', name: 'Spanish',         short: 'es' },
  { code: 'fr-FR', name: 'French',          short: 'fr' },
  { code: 'de-DE', name: 'German',          short: 'de' },
  { code: 'it-IT', name: 'Italian',         short: 'it' },
  { code: 'pt-PT', name: 'Portuguese',      short: 'pt' },
  { code: 'ru-RU', name: 'Russian',         short: 'ru' },
  { code: 'zh-CN', name: 'Chinese',         short: 'zh' },
  { code: 'ja-JP', name: 'Japanese',        short: 'ja' },
  { code: 'ko-KR', name: 'Korean',          short: 'ko' },
  { code: 'ar-SA', name: 'Arabic',          short: 'ar' },
];

let translatorInited = false;
function initTranslatorIfNeeded() {
  if (translatorInited) return;
  translatorInited = true;

  const srcSel = document.getElementById('src-lang');
  const tgtSel = document.getElementById('tgt-lang');
  // Build deduped target list (so we don't list "English" twice)
  const seenTgt = new Set();
  LANGUAGES.forEach(L => {
    srcSel.innerHTML += `<option value="${L.code}">${L.name}</option>`;
    if (!seenTgt.has(L.short)) {
      seenTgt.add(L.short);
      tgtSel.innerHTML += `<option value="${L.short}">${L.name}</option>`;
    }
  });
  srcSel.value = 'hi-IN'; // default: they speak Hindi
  tgtSel.value = 'en';    // default: I read English

  // If mid-session the user changes the source language, restart the engine cleanly ONCE
  srcSel.addEventListener('change', () => {
    if (translator.wantToListen) {
      clearTimeout(translator.restartTimer);
      const oldRec = translator.recognition;
      translator.recognition = null;
      translator.isListening = false;
      if (oldRec) {
        oldRec.onend = null;
        oldRec.onerror = null;
        try { oldRec.stop(); } catch (e) {}
      }
      translator.restartTimer = setTimeout(() => {
        if (translator.wantToListen) startTranslatorListening();
      }, 280);
    }
    if (translator.finalText && translator.mode === 'online') {
      translator.lastTranslated = '';
      scheduleTranslation();
    }
    // Offline mode: re-detect engines + refresh quick phrases for the new language
    if (translator.mode === 'offline') {
      detectOfflineEngines();
      renderQuickPhrases();
    }
  });

  // Target language change re-translates online text and updates offline engine checks
  tgtSel.addEventListener('change', () => {
    if (translator.finalText && translator.mode === 'online') {
      translator.lastTranslated = '';
      scheduleTranslation();
    }
    if (translator.mode === 'offline') {
      detectOfflineEngines();
      if (document.getElementById('offline-input-text')?.value.trim()) runOfflineTranslation();
    }
  });
}

function setTranslatorState(state, msg) {
  const pill = document.getElementById('translator-state-pill');
  const txt  = document.getElementById('translator-state-text');
  pill.className = `translator-state-pill ${state}`;
  txt.textContent = msg;
}

function setListenButton(listening) {
  const btn   = document.getElementById('translator-listen-btn');
  const label = btn.querySelector('.listen-label');
  const icon  = btn.querySelector('.listen-icon');
  if (listening) {
    btn.classList.add('listening');
    label.textContent = 'Tap to Stop Listening';
    icon.textContent  = '';
  } else {
    btn.classList.remove('listening');
    label.textContent = 'Tap to Start Listening';
    icon.textContent  = '';
  }
}

function toggleTranslatorListening() {
  getAudioContext();
  if (translator.wantToListen) {
    stopTranslatorListening();
  } else {
    startTranslatorListening();
  }
}

function startTranslatorListening() {
  // Pre-flight environment checks — catches issues that cause spurious "network" errors
  if (!window.isSecureContext) {
    setTranslatorState('error', 'This page must be served over HTTPS.');
    showStatus('Speech recognition requires HTTPS or localhost.', '', 6000);
    return;
  }

  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognition) {
    setTranslatorState('error', 'Speech recognition not supported. Use Chrome or Edge.');
    showStatus('Speech recognition not supported in this browser. Please use Chrome, or switch to Offline Mode.', '', 6000);
    return;
  }

  // Fresh session → reset retry tracking
  translator.consecutiveNetErrors = 0;
  translator.nextRetryMs = 280;
  hideOnlineDiagnostic();

  // Build a fresh recognition instance each session (avoids stale state)
  const rec = new SpeechRecognition();

  // KEY FIX #1: continuous = false. The auto-restart loop in onend is more reliable
  // than continuous mode on mobile Chrome.
  rec.continuous     = false;
  rec.interimResults = true;
  rec.maxAlternatives = 1;
  rec.lang = document.getElementById('src-lang').value || 'hi-IN';

  rec.onstart = () => {
    translator.isListening = true;
    setTranslatorState('listening', `Listening (${rec.lang})… speak now`);
  };

  // KEY FIX #2: onspeechstart proves the mic actually heard sound
  rec.onspeechstart = () => {
    setTranslatorState('speaking', `Hearing speech… transcribing`);
  };

  rec.onspeechend = () => {
    setTranslatorState('listening', `Listening (${rec.lang})…`);
  };

  rec.onresult = (event) => {
    // A real result arriving means the speech service IS reachable.
    // Reset the exponential-backoff counter and hide any error diagnostic.
    translator.consecutiveNetErrors = 0;
    translator.nextRetryMs = 280;
    hideOnlineDiagnostic();

    let interim = '';
    let newFinal = '';
    for (let i = event.resultIndex; i < event.results.length; i++) {
      const transcript = event.results[i][0].transcript;
      if (event.results[i].isFinal) newFinal += transcript + ' ';
      else                          interim  += transcript;
    }
    if (newFinal) {
      translator.finalText = (translator.finalText + ' ' + newFinal).trim();
      // Translate when we get a finalized chunk
      scheduleTranslation();
    }
    translator.interimText = interim;
    renderTranslatorTranscript();
  };

  // KEY FIX #3: handle ALL error types with proper diagnostics
  // The "network" error from Web Speech API does NOT mean the user is offline —
  // it means Chrome couldn't reach speech.googleapis.com. We handle that distinctly.
  rec.onerror = (e) => {
    console.warn('Speech recognition error:', e.error, e);
    switch (e.error) {
      case 'not-allowed':
      case 'service-not-allowed':
        setTranslatorState('error', 'Microphone permission denied. Allow in browser settings.');
        showStatus('Microphone permission denied. Click in address bar → Allow microphone.', '', 7000);
        translator.wantToListen = false;
        setListenButton(false);
        break;
      case 'no-speech':
        // Common — engine timed out waiting for sound. Just restart (handled in onend).
        setTranslatorState('idle', 'Didn\'t hear anything — listening again…');
        break;
      case 'aborted':
        // We aborted intentionally. onend will follow.
        break;
      case 'audio-capture':
        setTranslatorState('error', 'No microphone found. Connect a mic and try again.');
        showStatus('No microphone detected. Plug one in and reload.', '', 6000);
        translator.wantToListen = false;
        setListenButton(false);
        break;
      case 'network':
        // IMPORTANT: "network" from Web Speech = Chrome couldn't reach Google's
        // speech backend. It does NOT mean the user's internet is down.
        // Apply exponential backoff and show diagnostics if it keeps failing.
        translator.consecutiveNetErrors++;
        translator.nextRetryMs = Math.min(280 * (2 ** translator.consecutiveNetErrors), 6000);
        if (translator.consecutiveNetErrors >= 3) {
          // Stop the retry loop and show the diagnostic panel
          translator.wantToListen = false;
          setListenButton(false);
          setTranslatorState('error', 'Speech service unreachable');
          showOnlineDiagnostic();
        } else {
          setTranslatorState('error',
            `Speech service unreachable — retrying in ${Math.round(translator.nextRetryMs/1000)}s (${translator.consecutiveNetErrors}/3)…`);
        }
        break;
      case 'language-not-supported':
        setTranslatorState('error', `Language ${rec.lang} not supported on this browser.`);
        showStatus(`Language ${rec.lang} not supported by your browser. Try a different one.`, '', 6000);
        translator.wantToListen = false;
        setListenButton(false);
        break;
      default:
        setTranslatorState('error', `Error: ${e.error}. Will retry…`);
    }
  };

  // KEY FIX #4: restart on onend with exponential backoff, gated by wantToListen
  rec.onend = () => {
    translator.isListening = false;
    if (translator.wantToListen) {
      clearTimeout(translator.restartTimer);
      translator.restartTimer = setTimeout(() => {
        if (translator.wantToListen && !translator.isListening) {
          try { rec.start(); }
          catch (err) {
            console.warn('Restart failed, building fresh recognition:', err);
            translator.recognition = null;
            startTranslatorListening();
          }
        }
      }, translator.nextRetryMs);
    } else {
      setTranslatorState('idle', 'Idle — tap mic to begin');
    }
  };

  translator.recognition  = rec;
  translator.wantToListen = true;
  setListenButton(true);

  try {
    rec.start();
  } catch (err) {
    console.warn('Initial start failed:', err);
    setTranslatorState('error', 'Could not start mic. Refresh the page and try again.');
    translator.wantToListen = false;
    setListenButton(false);
  }
}



function stopTranslatorListening(temporarily = false) {
  clearTimeout(translator.restartTimer);
  translator.restartTimer = null;
  // If a temporary stop (e.g. user changed source language), keep wantToListen
  // so the engine restarts in onend. Otherwise clear it for good.
  if (!temporarily) translator.wantToListen = false;

  if (translator.recognition) {
    try { translator.recognition.stop(); } catch (e) { /* ignore */ }
  }
  if (!temporarily) {
    translator.isListening = false;
    setListenButton(false);
    setTranslatorState('idle', 'Idle — tap mic to begin');
  }
}

function renderTranslatorTranscript() {
  const el = document.getElementById('translator-transcript');
  const finalPart = translator.finalText
    ? `<span class="final">${escapeHtml(translator.finalText)}</span>`
    : '';
  const interimPart = translator.interimText
    ? `<span class="interim"> ${escapeHtml(translator.interimText)}</span>`
    : '';
  if (!finalPart && !interimPart) {
    el.innerHTML = `<span class="placeholder">Live transcription will appear here as they speak…</span>`;
  } else {
    el.innerHTML = finalPart + interimPart;
  }
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
    .replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}

// Debounce: only translate after 600ms of no new final text
function scheduleTranslation() {
  clearTimeout(translator.translateTimer);
  translator.translateTimer = setTimeout(runTranslation, 600);
}

function splitTranslationChunks(text, maxLen = 420) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  if (clean.length <= maxLen) return [clean];
  const sentences = clean.split(/(?<=[.!?।])\s+/);
  const chunks = [];
  let cur = '';
  for (const part of sentences) {
    if (part.length > maxLen) {
      if (cur) { chunks.push(cur); cur = ''; }
      const words = part.split(' ');
      let piece = '';
      for (const w of words) {
        if ((piece + ' ' + w).trim().length > maxLen) {
          if (piece) chunks.push(piece);
          piece = w.length > maxLen ? w.slice(0, maxLen) : w;
        } else {
          piece = (piece + ' ' + w).trim();
        }
      }
      if (piece) chunks.push(piece);
    } else if ((cur + ' ' + part).trim().length > maxLen) {
      if (cur) chunks.push(cur);
      cur = part;
    } else {
      cur = (cur + ' ' + part).trim();
    }
  }
  if (cur) chunks.push(cur);
  return chunks;
}

const MYMEMORY_BAD_RE = /MYMEMORY WARNING|QUERY LENGTH LIMIT|INVALID LANGUAGE PAIR|PLEASE SELECT TWO DISTINCT/i;

async function fetchMyMemoryChunk(chunk, sourceCode, targetCode, signal) {
  const cacheKey = `${sourceCode}|${targetCode}|${chunk}`;
  if (translator.chunkCache.has(cacheKey)) return translator.chunkCache.get(cacheKey);
  const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(chunk)}&langpair=${sourceCode}|${targetCode}`;
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  const status = Number(data && data.responseStatus);
  const translated = data && data.responseData && typeof data.responseData.translatedText === 'string'
    ? data.responseData.translatedText.trim() : '';
  if (!translated || (status && status !== 200) || MYMEMORY_BAD_RE.test(translated)) {
    throw new Error((data && data.responseDetails) || 'Translation service limit reached');
  }
  if (translator.chunkCache.size > 200) translator.chunkCache.clear();
  translator.chunkCache.set(cacheKey, translated);
  return translated;
}

async function translateViaChromeAI(text, srcShort, tgtShort, progressEl) {
  if (!('Translator' in self)) return null;
  const pairKey = `${srcShort}->${tgtShort}`;
  if (!translator.offline.aiTranslator || translator.offline.aiTranslatorPair !== pairKey) {
    const avail = await self.Translator.availability({ sourceLanguage: srcShort, targetLanguage: tgtShort });
    if (avail === 'unavailable') return null;
    const inst = await self.Translator.create({
      sourceLanguage: srcShort,
      targetLanguage: tgtShort,
      monitor(m) {
        if (!progressEl) return;
        m.addEventListener('downloadprogress', (e) => {
          const pct = Math.round((e.loaded || 0) * 100);
          window.setState?.(progressEl, 'loading', `Downloading language pack… ${pct}%`);
        });
      },
    });
    translator.offline.aiTranslator = inst;
    translator.offline.aiTranslatorPair = pairKey;
  }
  return await translator.offline.aiTranslator.translate(text);
}

async function runTranslation() {
  const sourceCode = document.getElementById('src-lang').value.split('-')[0]; // 'hi-IN' → 'hi'
  const targetCode = document.getElementById('tgt-lang').value;
  const text       = translator.finalText.trim();
  const pair       = `${sourceCode}|${targetCode}`;
  if (!text) return;
  if (text === translator.lastTranslated && pair === translator.lastTranslatedLang) return; // dedupe
  const transEl = document.getElementById('translator-translation');
  if (sourceCode === targetCode) {
    transEl.innerHTML = `<span>${escapeHtml(text)}</span>`;
    translator.lastTranslated = text;
    translator.lastTranslatedLang = pair;
    showSOSPopup();
    return;
  }

  /* Instant exact phrasebook hit even before calling the network */
  const pbExact = phrasebookLookup(text, sourceCode, targetCode, true);
  if (pbExact) {
    transEl.innerHTML = `<span>${escapeHtml(pbExact)}</span>`;
    translator.lastTranslated = text;
    translator.lastTranslatedLang = pair;
    showSOSPopup();
    playAlertChime();
    return;
  }

  if (translator.translateAbort) { try { translator.translateAbort.abort(); } catch (e) {} }
  const ctl = typeof AbortController === 'function' ? new AbortController() : null;
  translator.translateAbort = ctl;
  const gen = ++translator.translateGen;
  const timer = setTimeout(() => ctl && ctl.abort(), 10000);

  setTranslatorState('translating', `Translating to ${targetCode.toUpperCase()}…`);

  try {
    const chunks = splitTranslationChunks(text, 420);
    const out = [];
    for (const chunk of chunks) {
      out.push(await fetchMyMemoryChunk(chunk, sourceCode, targetCode, ctl ? ctl.signal : undefined));
      if (gen !== translator.translateGen) return;
    }
    const translated = out.join(' ');
    transEl.innerHTML = `<span>${escapeHtml(translated)}</span>`;
    translator.lastTranslated = text;
    translator.lastTranslatedLang = pair;
    showSOSPopup();
    playAlertChime();

    if (translator.wantToListen) {
      setTranslatorState('listening', `Listening (${document.getElementById('src-lang').value})…`);
    } else {
      setTranslatorState('idle', 'Translation done');
    }
  } catch (err) {
    if (gen !== translator.translateGen) return;
    console.warn('Online translation failed, trying offline fallback:', err);
    /* Automatic fallback: Chrome built-in Translator API, then fuzzy Phrasebook */
    try {
      const aiText = await translateViaChromeAI(text, sourceCode, targetCode, null);
      if (gen !== translator.translateGen) return;
      if (aiText) {
        transEl.innerHTML = `<span>${escapeHtml(aiText)}</span>`;
        translator.lastTranslated = text;
        translator.lastTranslatedLang = pair;
        showSOSPopup();
        setTranslatorState(translator.wantToListen ? 'listening' : 'idle', 'Translated via on-device AI');
        return;
      }
    } catch (e) {}
    const pbFuzzy = phrasebookLookup(text, sourceCode, targetCode, false);
    if (pbFuzzy) {
      transEl.innerHTML = `<span>${escapeHtml(pbFuzzy)}</span>`;
      translator.lastTranslated = text;
      translator.lastTranslatedLang = pair;
      showSOSPopup();
      setTranslatorState(translator.wantToListen ? 'listening' : 'idle', 'Matched safety phrasebook');
      return;
    }
    const msg = err && err.name === 'AbortError' ? 'Translation timed out' : (err.message || String(err));
    transEl.innerHTML = `<span class="placeholder">Translation failed: ${escapeHtml(msg)}. Check internet or switch to Offline.</span>`;
    setTranslatorState('error', 'Translation failed — check internet');
  } finally {
    clearTimeout(timer);
    if (translator.translateAbort === ctl) translator.translateAbort = null;
  }
}

function showSOSPopup() {
  document.getElementById('translator-sos-area').classList.remove('hidden');
}

function clearTranslator() {
  if (translator.translateAbort) { try { translator.translateAbort.abort(); } catch (e) {} translator.translateAbort = null; }
  translator.translateGen++;
  translator.finalText = '';
  translator.interimText = '';
  translator.lastTranslated = '';
  translator.lastTranslatedLang = '';
  document.getElementById('translator-transcript').innerHTML =
    `<span class="placeholder">Live transcription will appear here as they speak…</span>`;
  document.getElementById('translator-translation').innerHTML =
    `<span class="placeholder">Translation will appear here once we hear something.</span>`;
  document.getElementById('translator-sos-area').classList.add('hidden');
  showStatus('Transcript cleared.', 'info', 2500);
}


/* ═══════════════════════════════════════════════════════════════
   [TRANSLATOR · MODE SWITCH + ONLINE DIAGNOSTICS]
═══════════════════════════════════════════════════════════════ */

function switchTranslatorMode(mode) {
  if (mode !== 'online' && mode !== 'offline') return;
  translator.mode = mode;

  // Stop any active sessions when switching away
  if (mode === 'offline') {
    if (translator.wantToListen) stopTranslatorListening();
  } else {
    if (translator.offline.voskListening) stopOfflineVoice();
  }

  // Toggle buttons
  document.getElementById('mode-btn-online').classList.toggle('active',  mode === 'online');
  document.getElementById('mode-btn-offline').classList.toggle('active', mode === 'offline');
  document.getElementById('mode-btn-online').setAttribute('aria-selected',  mode === 'online');
  document.getElementById('mode-btn-offline').setAttribute('aria-selected', mode === 'offline');

  // Toggle panels
  document.getElementById('panel-online').classList.toggle('hidden',  mode !== 'online');
  document.getElementById('panel-offline').classList.toggle('hidden', mode !== 'offline');

  // Toggle info note
  document.getElementById('mode-info-online').classList.toggle('hidden',  mode !== 'online');
  document.getElementById('mode-info-offline').classList.toggle('hidden', mode !== 'offline');

  // First-time offline mode → detect available engines and build phrasebook chips
  if (mode === 'offline') {
    detectOfflineEngines();
    renderQuickPhrases();
  }

  hideOnlineDiagnostic();
}

function showOnlineDiagnostic() {
  const panel = document.getElementById('translator-diag-panel');
  const list  = document.getElementById('diag-list');
  if (!panel || !list) return;
  const items = [];

  const online  = navigator.onLine;
  const secure  = window.isSecureContext || location.hostname === 'localhost' || location.protocol === 'http:';
  const ua      = navigator.userAgent.toLowerCase();
  const isSafari  = /^((?!chrome|android).)*safari/i.test(navigator.userAgent);
  const isFirefox = ua.includes('firefox');
  const isBrave   = !!(navigator.brave && navigator.brave.isBrave);

  items.push(
    online
      ? 'Your internet IS working (device reports online)'
      : 'Your device reports it is offline — reconnect to Wi-Fi/data'
  );
  items.push(
    secure
      ? 'Page is on HTTPS (speech recognition is allowed here)'
      : 'Page is on HTTP — serve this over HTTPS'
  );

  if (isSafari)       items.push('Safari does not support the Web Speech API — use Chrome or switch to Offline mode');
  else if (isFirefox) items.push('Firefox does not support the Web Speech API — use Chrome or switch to Offline mode');
  else if (isBrave)   items.push('Brave blocks Google speech servers by default — switch to Offline mode');
  else if (online)    items.push('Chrome cannot reach Google\'s speech service (<code>speech.googleapis.com</code>). Common causes: college/office firewall, VPN, ISP filtering, or Google services restricted in your region.');

  items.push('<strong>Offline mode works with none of these issues</strong> — nothing leaves your device.');

  list.innerHTML = items.map(t => `<li>${t}</li>`).join('');
  panel.classList.remove('hidden');
}

function hideOnlineDiagnostic() {
  const panel = document.getElementById('translator-diag-panel');
  if (panel) panel.classList.add('hidden');
}

function retryOnlineSpeech() {
  translator.consecutiveNetErrors = 0;
  translator.nextRetryMs = 280;
  hideOnlineDiagnostic();
  startTranslatorListening();
}


/* ═══════════════════════════════════════════════════════════════
   [TRANSLATOR · OFFLINE — EMERGENCY PHRASEBOOK]
   Hand-curated safety phrases. Work instantly without any download
   and without any network. Covers Hindi ↔ English — the two most
   common pairs for users in India — and can be extended.
═══════════════════════════════════════════════════════════════ */

const PHRASEBOOK = {
  // key = source language short code; value = [{ text, aliases?, translations: {tgt: str}}]
  hi: [
    { text: 'मुझे मदद चाहिए',           aliases: ['मदद', 'बचाओ', 'mujhe madad chahiye', 'madad chahiye', 'bachao', 'madad karo'], translations: { en: 'I need help',                   es: 'Necesito ayuda',      fr: 'J\'ai besoin d\'aide',    de: 'Ich brauche Hilfe' }},
    { text: 'पुलिस को बुलाओ',          aliases: ['पुलिस बुलाओ', 'police bulao', 'police ko bulao', '112'], translations: { en: 'Call the police',                es: 'Llama a la policía',  fr: 'Appelez la police',        de: 'Ruf die Polizei' }},
    { text: 'कोई मेरा पीछा कर रहा है', aliases: ['पीछा कर रहा है', 'koi mera peecha kar raha hai', 'peecha kar raha hai', 'mera picha'], translations: { en: 'Someone is following me',        es: 'Alguien me sigue',    fr: 'Quelqu\'un me suit',       de: 'Jemand folgt mir' }},
    { text: 'मुझे डर लग रहा है',       aliases: ['डर लग रहा है', 'mujhe dar lag raha hai', 'dar lag raha hai'], translations: { en: 'I am scared',                    es: 'Tengo miedo',         fr: 'J\'ai peur',               de: 'Ich habe Angst' }},
    { text: 'मुझे अकेला छोड़ दो',       aliases: ['अकेला छोड़ दो', 'चले जाओ', 'छोड़ो मुझे', 'mujhe akela chhod do', 'chale jao', 'dur raho', 'chhodo mujhe'], translations: { en: 'Leave me alone',                 es: 'Déjame en paz',       fr: 'Laisse-moi tranquille',    de: 'Lass mich in Ruhe' }},
    { text: 'यहाँ से बाहर निकालो',     aliases: ['बाहर निकालो', 'yahan se bahar nikalo', 'bahar nikalo'], translations: { en: 'Get me out of here',             es: 'Sácame de aquí',      fr: 'Sors-moi d\'ici',          de: 'Hol mich hier raus' }},
    { text: 'मुझे डॉक्टर चाहिए',       aliases: ['डॉक्टर बुलाओ', 'अस्पताल', 'mujhe doctor chahiye', 'doctor bulao', 'hospital'], translations: { en: 'I need a doctor',                es: 'Necesito un médico',  fr: 'J\'ai besoin d\'un médecin', de: 'Ich brauche einen Arzt' }},
    { text: 'गाड़ी रोको',               aliases: ['रोको', 'gaadi roko', 'gadi roko', 'car roko', 'auto roko', 'yahan roko'], translations: { en: 'Stop the car',                   es: 'Para el coche',       fr: 'Arrêtez la voiture',       de: 'Halt das Auto an' }},
    { text: 'मुझे मत छुओ',             aliases: ['मत छुओ', 'haath mat lagao', 'mujhe mat chhuo', 'mat chhuo'], translations: { en: 'Do not touch me',                es: 'No me toques',        fr: 'Ne me touchez pas',        de: 'Fass mich nicht an' }},
    { text: 'क्या आप मुझे बता सकते हैं कहाँ हूँ?', aliases: ['मैं कहाँ हूँ', 'यह कौन सी जगह है', 'main kahan hoon', 'ye kaun si jagah hai', 'kahan hoon'], translations: { en: 'Can you tell me where I am?', es: '¿Puede decirme dónde estoy?', fr: 'Pouvez-vous me dire où je suis?', de: 'Können Sie mir sagen, wo ich bin?' }},
  ],
  en: [
    { text: 'I need help',            aliases: ['help', 'help me', 'please help', 'emergency'], translations: { hi: 'मुझे मदद चाहिए',            es: 'Necesito ayuda',       fr: 'J\'ai besoin d\'aide',  de: 'Ich brauche Hilfe' }},
    { text: 'Call the police',        aliases: ['police', 'call 112', 'call 911'], translations: { hi: 'पुलिस को बुलाओ',             es: 'Llama a la policía',   fr: 'Appelez la police',      de: 'Ruf die Polizei' }},
    { text: 'Someone is following me',aliases: ['following me', 'he is following me', 'stop following me'], translations: { hi: 'कोई मेरा पीछा कर रहा है',   es: 'Alguien me sigue',     fr: 'Quelqu\'un me suit',     de: 'Jemand folgt mir' }},
    { text: 'I am scared',            aliases: ['scared', 'i feel unsafe', 'not safe'], translations: { hi: 'मुझे डर लग रहा है',          es: 'Tengo miedo',          fr: 'J\'ai peur',             de: 'Ich habe Angst' }},
    { text: 'Leave me alone',         aliases: ['go away', 'stay away', 'back off'], translations: { hi: 'मुझे अकेला छोड़ दो',          es: 'Déjame en paz',        fr: 'Laisse-moi tranquille',  de: 'Lass mich in Ruhe' }},
    { text: 'Do not touch me',        aliases: ['don t touch me', 'dont touch me', 'stop touching me'], translations: { hi: 'मुझे मत छुओ',                 es: 'No me toques',         fr: 'Ne me touchez pas',      de: 'Fass mich nicht an' }},
    { text: 'Where am I?',            aliases: ['where am i', 'what place is this'], translations: { hi: 'मैं कहाँ हूँ?',               es: '¿Dónde estoy?',        fr: 'Où suis-je?',            de: 'Wo bin ich?' }},
    { text: 'I need a doctor',        aliases: ['call an ambulance', 'ambulance', 'hospital'], translations: { hi: 'मुझे डॉक्टर चाहिए',          es: 'Necesito un médico',   fr: 'J\'ai besoin d\'un médecin', de: 'Ich brauche einen Arzt' }},
    { text: 'Stop the car',           aliases: ['stop here', 'let me out', 'stop the cab', 'stop the auto'], translations: { hi: 'गाड़ी रोको',                  es: 'Para el coche',        fr: 'Arrêtez la voiture',     de: 'Halt das Auto an' }},
  ],
};

function normPhrase(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[?!.,।'"()\-:;\/]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function phrasebookLookup(text, srcShort, tgtShort, exactOnly = false) {
  const norm = normPhrase(text);
  if (!norm) return null;
  const buckets = PHRASEBOOK[srcShort] ? [PHRASEBOOK[srcShort]] : Object.values(PHRASEBOOK);

  /* Pass 1: exact normalized match on phrase or aliases */
  for (const bucket of buckets) {
    for (const entry of bucket) {
      const out = entry.translations[tgtShort];
      if (!out) continue;
      const candidates = [entry.text].concat(entry.aliases || []);
      if (candidates.some(c => normPhrase(c) === norm)) return out;
    }
  }
  if (exactOnly) return null;

  /* Pass 2: multi-phrase / substring match (handles longer spoken or typed sentences) */
  const matched = [];
  for (const bucket of buckets) {
    for (const entry of bucket) {
      const out = entry.translations[tgtShort];
      if (!out) continue;
      const candidates = [entry.text].concat(entry.aliases || []);
      const hit = candidates.some(c => {
        const nc = normPhrase(c);
        return nc.length >= 4 && (norm.includes(nc) || (norm.length >= 6 && nc.includes(norm)));
      });
      if (hit && matched.indexOf(out) === -1) matched.push(out);
    }
  }
  return matched.length ? matched.join(' · ') : null;
}

function renderQuickPhrases() {
  const wrap = document.getElementById('quick-phrases-list');
  if (!wrap) return;
  const srcCode = getSourceShort();
  const bucket = PHRASEBOOK[srcCode] || PHRASEBOOK['hi'];
  wrap.innerHTML = bucket.slice(0, 6).map(entry =>
    `<button class="quick-phrase-chip" onclick="applyQuickPhrase(${JSON.stringify(entry.text).replace(/"/g, '&quot;')})">${escapeHtml(entry.text)}</button>`
  ).join('');
}

function applyQuickPhrase(text) {
  document.getElementById('offline-input-text').value = text;
  runOfflineTranslation();
}


/* ═══════════════════════════════════════════════════════════════
   [TRANSLATOR · OFFLINE — ENGINE DETECTION]
   Three tiers, in order of preference:
     1. Chrome's built-in `Translator` API (Chrome 138+) — offline, unlimited
     2. Emergency phrasebook — built-in, instant, limited
     3. Vosk (speech-to-text only) — optional 40MB download
═══════════════════════════════════════════════════════════════ */

function getSourceShort() {
  const full = (document.getElementById('src-lang')?.value || 'hi-IN');
  return full.split('-')[0];
}
function getTargetShort() {
  return document.getElementById('tgt-lang')?.value || 'en';
}

function setEngineChip(id, status) {
  // status: 'on' | 'off' | 'pending'
  const el = document.getElementById(id);
  if (!el) return;
  el.classList.remove('on', 'off', 'pending');
  el.classList.add(status);
}

async function detectOfflineEngines() {
  // Phrasebook is always available
  setEngineChip('engine-chip-dict', 'on');

  // Chrome AI Translator: check for window.Translator (Chrome 138+)
  try {
    if ('Translator' in self && typeof self.Translator.availability === 'function') {
      const srcShort = getSourceShort();
      const tgtShort = getTargetShort();
      const avail = await self.Translator.availability({ sourceLanguage: srcShort, targetLanguage: tgtShort });
      if (avail === 'available' || avail === 'downloadable' || avail === 'downloading') {
        setEngineChip('engine-chip-ai', 'on');
      } else {
        setEngineChip('engine-chip-ai', 'off');
      }
    } else {
      setEngineChip('engine-chip-ai', 'off');
    }
  } catch (e) {
    console.warn('Translator API check failed:', e);
    setEngineChip('engine-chip-ai', 'off');
  }

  // Vosk: ready only when the loaded model matches the currently selected source language
  const srcShort = getSourceShort();
  const readyForLang = translator.offline.voskReady && translator.offline.voskLoadedLang === srcShort;
  setEngineChip('engine-chip-voice', readyForLang ? 'on' : 'off');
  const dlBtn = document.getElementById('voice-download-btn');
  if (dlBtn && !dlBtn.disabled) {
    const meta = VOSK_MODELS[srcShort];
    if (meta && meta.url && 'caches' in window) {
      caches.open(VOSK_CACHE).then(c => c.match(meta.url)).then(hit => {
        if (hit && !dlBtn.disabled) dlBtn.textContent = 'Load cached voice model';
        else if (!dlBtn.disabled) dlBtn.textContent = `Download voice model (~${meta.size} MB)`;
      }).catch(() => {});
    } else if (meta && !meta.url) {
      dlBtn.textContent = 'Load model from file';
    }
  }
}


/* ═══════════════════════════════════════════════════════════════
   [TRANSLATOR · OFFLINE — TRANSLATION]
   Tries in order:
     1. Phrasebook match (instant, fuzzy + Hinglish-aware)
     2. Chrome window.Translator (offline, unlimited, Chrome 138+)
     3. Fallback: MyMemory if device is actually online (chunked + validated)
     4. Else: graceful error
═══════════════════════════════════════════════════════════════ */

async function runOfflineTranslation() {
  const input = document.getElementById('offline-input-text').value.trim();
  if (!input) {
    showStatus('Type or speak something first.', 'info', 2500);
    return;
  }

  const gen = ++translator.offlineTranslateGen;
  const srcShort = getSourceShort();
  const tgtShort = getTargetShort();

  // Update the "original" display
  document.getElementById('offline-transcript').innerHTML =
    `<span class="final">${escapeHtml(input)}</span>`;

  const transEl    = document.getElementById('offline-translation');
  const engineBadge = document.getElementById('offline-engine-used');
  transEl.innerHTML = `<span class="placeholder">Translating offline…</span>`;
  engineBadge.textContent = '';

  // Same language → just echo
  if (srcShort === tgtShort) {
    transEl.innerHTML = `<span>${escapeHtml(input)}</span>`;
    engineBadge.textContent = '(same language)';
    showOfflineSOSPopup();
    return;
  }

  // Tier 1: exact phrasebook match
  const pbExact = phrasebookLookup(input, srcShort, tgtShort, true);
  if (pbExact) {
    transEl.innerHTML = `<span>${escapeHtml(pbExact)}</span>`;
    engineBadge.textContent = '· phrasebook';
    showOfflineSOSPopup();
    playAlertChime();
    return;
  }

  // Tier 2: Chrome built-in Translator API
  try {
    const translated = await translateViaChromeAI(input, srcShort, tgtShort, transEl);
    if (gen !== translator.offlineTranslateGen) return;
    if (translated) {
      transEl.innerHTML = `<span>${escapeHtml(translated)}</span>`;
      engineBadge.textContent = '· Chrome AI (offline)';
      showOfflineSOSPopup();
      playAlertChime();
      return;
    }
  } catch (err) {
    console.warn('Chrome Translator failed:', err);
  }

  // Tier 3: fuzzy / partial phrasebook match before hitting network
  const pbFuzzy = phrasebookLookup(input, srcShort, tgtShort, false);
  if (pbFuzzy && navigator.onLine === false) {
    transEl.innerHTML = `<span>${escapeHtml(pbFuzzy)}</span>`;
    engineBadge.textContent = '· phrasebook';
    showOfflineSOSPopup();
    playAlertChime();
    return;
  }

  // Tier 4: MyMemory fallback if device is actually online
  if (navigator.onLine) {
    const ctl = typeof AbortController === 'function' ? new AbortController() : null;
    const t = setTimeout(() => ctl && ctl.abort(), 10000);
    try {
      const chunks = splitTranslationChunks(input, 420);
      const out = [];
      for (const chunk of chunks) {
        out.push(await fetchMyMemoryChunk(chunk, srcShort, tgtShort, ctl ? ctl.signal : undefined));
        if (gen !== translator.offlineTranslateGen) return;
      }
      transEl.innerHTML = `<span>${escapeHtml(out.join(' '))}</span>`;
      engineBadge.textContent = '· MyMemory (network)';
      showOfflineSOSPopup();
      playAlertChime();
      return;
    } catch (e) {
      console.warn('MyMemory fallback failed:', e);
    } finally {
      clearTimeout(t);
    }
  }

  if (gen !== translator.offlineTranslateGen) return;
  if (pbFuzzy) {
    transEl.innerHTML = `<span>${escapeHtml(pbFuzzy)}</span>`;
    engineBadge.textContent = '· phrasebook';
    showOfflineSOSPopup();
    playAlertChime();
    return;
  }

  // Tier 5: nothing worked
  transEl.innerHTML =
    `<span class="placeholder">No offline engine available for ${escapeHtml(srcShort)}→${escapeHtml(tgtShort)}. ` +
    `Use a quick safety phrase above, Chrome 138+ offline translation, or connect to the internet.</span>`;
}

function showOfflineSOSPopup() {
  document.getElementById('offline-sos-area').classList.remove('hidden');
}

function clearOfflineTranslator() {
  document.getElementById('offline-input-text').value = '';
  document.getElementById('offline-transcript').innerHTML =
    `<span class="placeholder">Text you type or speak appears here…</span>`;
  document.getElementById('offline-translation').innerHTML =
    `<span class="placeholder">Translation will appear here.</span>`;
  document.getElementById('offline-engine-used').textContent = '';
  document.getElementById('offline-sos-area').classList.add('hidden');
  showStatus('Cleared.', 'info', 2000);
}


/* ═══════════════════════════════════════════════════════════════
   [TRANSLATOR · OFFLINE — VOSK VOICE INPUT]
   Vosk is a free on-device speech engine (WebAssembly). First use
   downloads ~40 MB for the selected source language; afterwards it
   works with zero network.

   If loading fails (CDN blocked, slow network, etc.) the user can
   still type — graceful degradation.
═══════════════════════════════════════════════════════════════ */
/* ═══════════════════════════════════════════════════════════════
   PATCH for SafeHer · script.js
   Replace EVERYTHING between line 1934 and line 2062 (inclusive)
   of your existing script.js with the block below.
   That is: from `const VOSK_MODELS = {` through the closing `}`
   of `loadScript()`. Keep startOfflineVoice/stopOfflineVoice as-is.
═══════════════════════════════════════════════════════════════ */

// CORS-safe mirrors only. (alphacephei.com sends no CORS headers
// → silent failure in browsers.) Sizes in MB are approximate.
const VOSK_MODELS = {
  en: { url: 'https://ccoreilly.github.io/vosk-browser/models/vosk-model-small-en-us-0.15.tar.gz', size: 40 },
  fr: { url: 'https://ccoreilly.github.io/vosk-browser/models/vosk-model-small-fr-pguyot-0.3.tar.gz', size: 41 },
  es: { url: 'https://ccoreilly.github.io/vosk-browser/models/vosk-model-small-es-0.3.tar.gz',     size: 39 },
  de: { url: 'https://ccoreilly.github.io/vosk-browser/models/vosk-model-small-de-0.15.tar.gz',    size: 45 },
  ru: { url: 'https://ccoreilly.github.io/vosk-browser/models/vosk-model-small-ru-0.4.tar.gz',     size: 45 },
  zh: { url: 'https://ccoreilly.github.io/vosk-browser/models/vosk-model-small-cn-0.3.tar.gz',     size: 42 },
  it: { url: 'https://ccoreilly.github.io/vosk-browser/models/vosk-model-small-it-0.4.tar.gz',     size: 48 },
  pt: { url: 'https://ccoreilly.github.io/vosk-browser/models/vosk-model-small-pt-0.3.tar.gz',     size: 31 },
  ml: { url: 'https://ccoreilly.github.io/vosk-browser/models/vosk-model-malayalam-bigram.tar.gz', size: 80 },
  // Languages without a CORS-safe public mirror. User must use the
  // "Load from file" button (downloaded once from alphacephei.com, picked manually).
  // Includes most Indian languages — the alphacephei CDN blocks browser fetches.
  hi: { url: null, size: 42 },
  bn: { url: null, size: 35 },
  ta: { url: null, size: 50 },
  te: { url: null, size: 35 },
  mr: { url: null, size: 35 },
  gu: { url: null, size: 35 },
  kn: { url: null, size: 35 },
  pa: { url: null, size: 35 },
  ur: { url: null, size: 35 },
  ja: { url: null, size: 50 },
  ko: { url: null, size: 80 },
};

const VOSK_CACHE = 'safeher-vosk-v1';

function toggleOfflineVoice() {
  if (translator.offline.voskListening) { stopOfflineVoice(); return; }
  if (!translator.offline.voskReady) {
    document.getElementById('offline-voice-setup').classList.remove('hidden');
    return;
  }
  startOfflineVoice();
}

function hideVoiceSetup() {
  document.getElementById('offline-voice-setup').classList.add('hidden');
}

// Public entry point — bound to the "Download voice model" button.
async function downloadOfflineVoiceModel() {
  const srcShort = getSourceShort();
  const meta = VOSK_MODELS[srcShort];

  // No CORS-safe URL for this language → auto-open the file picker.
  // This covers Hindi and most Indian languages (alphacephei.com blocks
  // browser fetches; ccoreilly's mirror doesn't host them). Showing a
  // toast and returning leaves the user thinking the button is broken,
  // so we trigger the picker instead and explain inline.
  if (!meta || !meta.url) {
    showStatus(
      `ℹ️ No online model for "${srcShort}". Pick the .tar.gz file you downloaded from alphacephei.com.`,
      '', 6000
    );
    const picker = document.getElementById('vosk-file-input');
    if (picker) picker.click();
    return;
  }
  await _loadVoskModel(srcShort, meta.url, meta.size * 1024 * 1024, /*fromFile*/ false);
}

// Public entry point — bound to the file-picker.
async function loadModelFromFile(file) {
  if (!file) return;
  const srcShort = getSourceShort();
  const blobUrl  = URL.createObjectURL(file);
  await _loadVoskModel(srcShort, blobUrl, file.size, /*fromFile*/ true);
}

// Core loader: streams, shows real progress, caches, hands a blob: URL to Vosk.
async function _loadVoskModel(srcShort, sourceUrl, sizeHint, fromFile) {
  const btn    = document.getElementById('voice-download-btn');
  const wrap   = document.getElementById('voice-progress-wrap');
  const fill   = document.getElementById('voice-progress-fill');
  const pctEl  = document.getElementById('voice-progress-pct');
  const textEl = document.getElementById('voice-progress-text');

  btn.disabled = true;
  btn.textContent = 'Working…';
  wrap.classList.remove('hidden');
  fill.style.width = '2%';
  pctEl.textContent = '2%';

  // 1) Load the vosk-browser library (≈100 KB, cached in Cache API so it works offline after first load)
  const VOSK_LIB_URL = 'https://cdn.jsdelivr.net/npm/vosk-browser@0.0.8/dist/vosk.js';
  try {
    if (typeof Vosk === 'undefined') {
      textEl.textContent = 'Loading speech engine…';
      await loadCachedScript(VOSK_LIB_URL);
    }
  } catch (err) {
    if (fromFile && sourceUrl.startsWith('blob:')) { try { URL.revokeObjectURL(sourceUrl); } catch (e) {} }
    return _voskFail(textEl, btn, fill, 'Engine library blocked or offline before first setup. Connect once and retry.');
  }

  // 2) Get the model archive
  let blobUrl = sourceUrl;
  let shouldRevoke = fromFile && sourceUrl.startsWith('blob:');
  try {
    if (fromFile) {
      // User-picked file → already a blob: URL, nothing to fetch.
      textEl.textContent = 'Reading file…';
      fill.style.width = '60%';
      pctEl.textContent = '60%';
    } else {
      // Try Cache API first (instant on revisit, works 100% offline).
      const cache = ('caches' in window) ? await caches.open(VOSK_CACHE) : null;
      let resp   = cache ? await cache.match(sourceUrl) : null;

      if (resp) {
        textEl.textContent = 'Loading from cache…';
        fill.style.width = '70%';
        pctEl.textContent = '70%';
        const blob = await resp.blob();
        blobUrl    = URL.createObjectURL(blob);
        shouldRevoke = true;
      } else {
        textEl.textContent = 'Downloading model…';
        resp = await fetch(sourceUrl, { mode: 'cors' });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);

        const total  = Number(resp.headers.get('content-length')) || sizeHint || 0;
        const reader = resp.body.getReader();
        const chunks = [];
        let received = 0;

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          chunks.push(value);
          received += value.length;
          if (total) {
            const pct = Math.min(95, Math.round((received / total) * 95));
            fill.style.width = `${pct}%`;
            pctEl.textContent = `${pct}% · ${(received / 1048576).toFixed(1)} MB`;
          } else {
            pctEl.textContent = `${(received / 1048576).toFixed(1)} MB`;
          }
        }

        const blob = new Blob(chunks, { type: 'application/octet-stream' });
        if (cache) {
          await cache.put(sourceUrl, new Response(blob.slice(), {
            headers: { 'Content-Type': 'application/octet-stream' }
          }));
        }
        blobUrl = URL.createObjectURL(blob);
        shouldRevoke = true;
      }
    }
  } catch (err) {
    console.error('[Vosk] model fetch failed:', err);
    if (shouldRevoke) { try { URL.revokeObjectURL(blobUrl); } catch (e) {} }
    return _voskFail(
      textEl, btn, fill,
      `Download blocked (${err.message}). Tap "Load model from file" and pick the .tar.gz manually.`
    );
  }

  // 3) Hand the blob: URL to Vosk. Same-origin → no CORS, always works.
  try {
    textEl.textContent = 'Unpacking model…';
    fill.style.width = '97%';
    pctEl.textContent = '97%';

    if (translator.offline.voskModel && typeof translator.offline.voskModel.terminate === 'function') {
      try { translator.offline.voskModel.terminate(); } catch (e) {}
    }
    const model = await Vosk.createModel(blobUrl);

    translator.offline.voskModel      = model;
    translator.offline.voskLoadedLang = srcShort;
    translator.offline.voskReady      = true;

    fill.style.width = '100%';
    pctEl.textContent = '100%';
    textEl.textContent = 'Voice model ready!';
    btn.disabled = false;
    btn.textContent = 'Voice model ready';
    setEngineChip('engine-chip-voice', 'on');
    showStatus('Offline voice ready. Tap Voice to start.', 'success', 5000);
    setTimeout(() => document.getElementById('offline-voice-setup').classList.add('hidden'), 1200);
  } catch (err) {
    console.error('[Vosk] model unpack failed:', err);
    _voskFail(textEl, btn, fill, `Could not unpack model: ${err.message || err}`);
  } finally {
    if (shouldRevoke) { try { URL.revokeObjectURL(blobUrl); } catch (e) {} }
  }
}

function _voskFail(textEl, btn, fill, msg) {
  textEl.textContent = msg;
  fill.style.width = '0%';
  btn.disabled = false;
  btn.textContent = 'Retry download (~40 MB)';
  showStatus(msg, '', 7000);
}

async function loadCachedScript(url) {
  if (typeof Vosk !== 'undefined') return;
  try {
    const cache = ('caches' in window) ? await caches.open(VOSK_CACHE) : null;
    let resp = cache ? await cache.match(url) : null;
    if (!resp && navigator.onLine !== false) {
      const fetched = await fetch(url, { mode: 'cors' });
      if (fetched.ok) {
        if (cache) await cache.put(url, fetched.clone());
        resp = fetched;
      }
    }
    if (resp) {
      const code = await resp.text();
      const blobUrl = URL.createObjectURL(new Blob([code], { type: 'application/javascript' }));
      try { await loadScript(blobUrl); return; } finally { URL.revokeObjectURL(blobUrl); }
    }
  } catch (e) {}
  await loadScript(url);
}

function loadScript(url) {
  return new Promise((resolve, reject) => {
    if (document.querySelector(`script[src="${url}"]`)) return resolve();
    const s = document.createElement('script');
    s.src = url;
    s.async = true;
    s.onload  = () => resolve();
    s.onerror = () => reject(new Error(`Failed to load ${url}`));
    document.head.appendChild(s);
  });
}
async function startOfflineVoice() {
  if (!translator.offline.voskReady) {
    showStatus('Offline voice model not loaded yet.', '', 4000);
    return;
  }

  // If the user changed source language since the model was loaded, rebuild
  if (translator.offline.voskLoadedLang !== getSourceShort()) {
    showStatus('Language changed — load the offline voice model for the new language.', '', 6000);
    translator.offline.voskReady = false;
    setEngineChip('engine-chip-voice', 'off');
    document.getElementById('offline-voice-setup').classList.remove('hidden');
    const btn = document.getElementById('voice-download-btn');
    btn.disabled = false;
    btn.textContent = 'Download voice model (~40 MB)';
    detectOfflineEngines();
    return;
  }

  const pill = document.getElementById('offline-voice-pill');
  const pillTxt = document.getElementById('offline-voice-text');
  pill.classList.remove('hidden');
  pill.className = 'translator-state-pill listening';
  pillTxt.textContent = 'Listening offline — speak now';

  let stream = null, ac = null, recognizer = null, processor = null, silentGain = null;
  try {
    // Mic access — request mono 16 kHz where possible
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        channelCount: 1,
        sampleRate: 16000,
      },
      video: false,
    });

    ac = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 16000 });
    if (ac.state === 'suspended') await ac.resume();
    const actualRate = ac.sampleRate || 16000;

    // Match KaldiRecognizer to the actual hardware AudioContext sample rate (prevents garbled audio on 44.1/48kHz devices)
    const model = translator.offline.voskModel;
    recognizer = new model.KaldiRecognizer(actualRate);
    recognizer.setWords(true);

    recognizer.on('result', (msg) => {
      const text = msg?.result?.text;
      if (text && text.trim()) {
        const inputEl = document.getElementById('offline-input-text');
        inputEl.value = (inputEl.value + ' ' + text).trim();
        runOfflineTranslation();
      }
    });

    recognizer.on('partialresult', (msg) => {
      const partial = msg?.result?.partial;
      if (partial) {
        pillTxt.textContent = `…${partial}`;
      }
    });

    const source = ac.createMediaStreamSource(stream);
    const bufferSize = 4096;
    processor = ac.createScriptProcessor(bufferSize, 1, 1);
    silentGain = ac.createGain();
    silentGain.gain.value = 0;

    processor.onaudioprocess = (e) => {
      try {
        recognizer.acceptWaveform(e.inputBuffer);
      } catch (err) {
        console.debug('acceptWaveform skip:', err?.message);
      }
    };

    source.connect(processor);
    processor.connect(silentGain);
    silentGain.connect(ac.destination);

    translator.offline.voskRecognizer = recognizer;
    translator.offline.voskAudioCtx   = ac;
    translator.offline.voskStream     = stream;
    translator.offline.voskNode       = processor;
    translator.offline.voskListening  = true;

    const voiceBtn = document.getElementById('offline-voice-btn');
    voiceBtn.classList.add('listening');
    voiceBtn.textContent = 'Stop';
  } catch (err) {
    try { if (processor) processor.disconnect(); } catch (e) {}
    try { if (silentGain) silentGain.disconnect(); } catch (e) {}
    try { if (ac) ac.close(); } catch (e) {}
    try { if (stream) stream.getTracks().forEach(t => t.stop()); } catch (e) {}
    try { if (recognizer) recognizer.remove(); } catch (e) {}
    console.error('Offline voice start failed:', err);
    pill.className = 'translator-state-pill error';
    pillTxt.textContent = `${err.message || 'Could not start microphone'}`;
    showStatus(`Offline voice failed: ${err.message || err}`, '', 5000);
  }
}

function stopOfflineVoice() {
  const o = translator.offline;
  try { if (o.voskNode)      o.voskNode.disconnect(); } catch (e) {}
  try { if (o.voskAudioCtx)  o.voskAudioCtx.close();   } catch (e) {}
  try { if (o.voskStream)    o.voskStream.getTracks().forEach(t => t.stop()); } catch (e) {}
  try { if (o.voskRecognizer) o.voskRecognizer.remove(); } catch (e) {}

  o.voskNode = null;
  o.voskAudioCtx = null;
  o.voskStream = null;
  o.voskRecognizer = null;
  o.voskListening = false;

  const pill = document.getElementById('offline-voice-pill');
  pill.classList.add('hidden');
  pill.className = 'translator-state-pill idle hidden';

  const voiceBtn = document.getElementById('offline-voice-btn');
  voiceBtn.classList.remove('listening');
  voiceBtn.innerHTML = 'Voice';
}


/* ═══════════════════════════════════════════════════════════════
   [INIT] DOMContentLoaded
═══════════════════════════════════════════════════════════════ */
document.addEventListener('DOMContentLoaded', () => {
  renderContacts();
  renderIncidents();
  renderRecordings();
  loadF2SKey();
  loadAutoEvidencePref();
  wireAudioDurationChips();
  restoreSafetyTimer();
  SafeHerEvidence.hydrate();

  // Secret keyboard shortcut: press S three times quickly = SOS (never on Ctrl/Cmd/Alt, held keys, or form fields)
  let keyCount = 0;
  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
    if (e.key && e.key.toLowerCase() === 's') {
      keyCount++;
      clearTimeout(window._keyTimer);
      window._keyTimer = setTimeout(() => { keyCount = 0; }, 1500);
      if (keyCount >= 3) { keyCount = 0; triggerSOS(); }
    }
  });

  setTimeout(() => {
    showStatus('Welcome to SafeHer! Add emergency contacts first to enable SOS calling.', 'info', 6000);
  }, 600);
});
