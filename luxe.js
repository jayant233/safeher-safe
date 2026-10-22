/* SafeHer luxe.js: tab-change scroll reset, SOS pill, Shield ring (4 real signals), soft haptics, pause-when-hidden. Only new behaviour: the SOS pill clicks the existing #sos-btn. */
(function () {
  'use strict';
  const $ = s => document.querySelector(s);
  const ls = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : v; } catch (e) { return d; } };
  const buzz = ms => { try { ls('safeher_vibrate', '1') !== '0' && navigator.vibrate && navigator.vibrate(ms); } catch (e) {} };
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  let geo = false, prev = 0, celebrated = false;

  function shield() {
    let c = [], t = [];
    try { c = JSON.parse(ls('safeher_contacts', '[]')) || []; t = JSON.parse(ls('safeher_telegram', '[]')) || []; } catch (e) {}
    const n = (c.length > 0) + (c.length > 1) + (t.length > 0) + (geo ? 1 : 0), b = $('#sos-btn');
    if (!b) return;
    b.style.setProperty('--shield', n);
    if (n === 4 && prev < 4 && !celebrated) { celebrated = true; buzz(20); b.classList.add('lx-bloom'); setTimeout(() => b.classList.remove('lx-bloom'), 1200); }
    prev = n;
  }

  const orig = window.switchTab;
  if (typeof orig === 'function') window.switchTab = function (name) {
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' });   /* instant: polish.css sets html{scroll-behavior:smooth} */
    orig.call(window, name); document.body.dataset.lxTab = name; shield();
  };
  document.body.dataset.lxTab = 'home';

  const pill = document.createElement('button');
  pill.type = 'button'; pill.className = 'sos-pill'; pill.textContent = 'SOS'; pill.setAttribute('aria-label', 'SOS');
  pill.addEventListener('click', () => { const b = $('#sos-btn'); if (b) b.click(); });
  document.body.appendChild(pill);

  try {
    navigator.permissions && navigator.permissions.query({ name: 'geolocation' }).then(p => {
      const sync = () => { geo = p.state === 'granted'; shield(); }; p.onchange = sync; sync();
    }).catch(() => {});
  } catch (e) {}

  document.addEventListener('pointerdown', e => { if (e.target.closest && e.target.closest('.tab-btn,.qa,.chip,.btn-primary,.sos-pill')) buzz(8); }, { passive: true });
  document.addEventListener('visibilitychange', () => { document.documentElement.classList.toggle('lx-paused', document.hidden); if (!document.hidden) shield(); });
  window.addEventListener('focus', shield); window.addEventListener('storage', shield);
  setInterval(() => { if (!document.hidden && document.body.dataset.lxTab === 'home') shield(); }, 3000);
  /* Sheets spring up once (Settings redraws itself on every change, so lx-in comes off again); the toggle thumb glides after that redraw. */
  new MutationObserver(ms => ms.forEach(m => m.addedNodes.forEach(n => {
    if (n.id === 'call-options-popup') { n.classList.add('sheet-backdrop'); n.firstElementChild.classList.add('sheet'); }   /* call options reuse the glass sheet */
    if (n.nodeType === 1 && n.querySelector && n.querySelector('.sheet')) { n.classList.add('lx-in'); setTimeout(() => n.classList.remove('lx-in'), 700); }
  }))).observe(document.body, { childList: true });
  const setPref0 = window.setPref;
  if (typeof setPref0 === 'function') window.setPref = function (k) {
    const r = setPref0.apply(this, arguments);
    const t = k === 'safeher_vibrate' && !reduce.matches && document.querySelector('.sheet .toggle-switch');
    if (t) { t.classList.add('lx-flip'); void t.offsetWidth; requestAnimationFrame(() => t.classList.remove('lx-flip')); }
    return r;
  };
  /* Contacts: avatar hue family (lilac, rose, teal) from the name; a new row springs in and its avatar draws a teal check, once. */
  const fam = [[258, 50], [330, 46], [168, 29]], ids = () => { try { return JSON.parse(ls('safeher_contacts', '[]')).map(c => c.id); } catch (e) { return []; } };
  const ck = '<svg class="lx-ck" style="grid-area:1/1;color:var(--green);animation:lx-vt-out .4s 1.2s forwards" width="48" height="48" viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="24" cy="24" r="23" stroke-width="2" style="fill:var(--surface-3)"/><path d="M14 25l7 7 13-15" pathLength="1" stroke-dasharray="1" style="animation:lx-dash .4s .35s var(--ease-out) backwards"/></svg>';
  const paint = () => document.querySelectorAll('.contact-avatar').forEach(a => {
    const n = (a.parentNode.querySelector('.contact-name span') || a).textContent, s = [...n].reduce((t, c) => (t * 31 + c.charCodeAt(0)) >>> 0, 7), f = fam[s % 3];
    a.style.setProperty('--h', f[0] + (s % 5) * 3 - 6); a.style.setProperty('--l', f[1] + '%');
  });
  let had = ids(); const rc0 = window.renderContacts;
  if (typeof rc0 === 'function') window.renderContacts = function () {
    const r = rc0.apply(this, arguments), now = ids(), row = document.querySelectorAll('#contacts-list .contact-item')[now.findIndex(x => had.indexOf(x) < 0)];
    had = now; paint();
    if (row && !reduce.matches) {
      const a = row.querySelector('.contact-avatar'); row.classList.add('lx-new'); a.insertAdjacentHTML('beforeend', ck); buzz(12); row.scrollIntoView({ block: 'center', behavior: 'smooth' });
      setTimeout(() => { row.classList.remove('lx-new'); const k = a.querySelector('.lx-ck'); if (k) k.remove(); }, 1700);
    }
    return r;
  };
  /* CP8 Tools: timer ring angle + urgent tint, done pulse, calm cancel check */
  const tmD = () => $('#timer-display');
  const tmSync = () => { try {
    const d = tmD(), a = $('#timer-ring-arc'); if (!d || !a) return;
    const C = parseFloat(a.style.strokeDasharray) || 1, o = parseFloat(a.style.strokeDashoffset) || 0;
    d.style.setProperty('--tm-ang', (360 * (1 - o / C)).toFixed(1) + 'deg'); d.classList.toggle('lx-low', a.classList.contains('urgent'));
  } catch (e) {} };
  const ut0 = window.updateTimerDisplay;
  if (typeof ut0 === 'function') window.updateTimerDisplay = function () {
    const r = ut0.apply(this, arguments); tmSync();
    try { if (timerSecondsLeft <= 0) { const c = tmD().closest('.card'); c.classList.add('lx-done'); setTimeout(() => c.classList.remove('lx-done'), 700); } } catch (e) {}
    return r;
  };
  const ct0 = window.cancelSafetyTimer;
  if (typeof ct0 === 'function') window.cancelSafetyTimer = function () {
    const r = ct0.apply(this, arguments), c = tmD().closest('.card');
    if (!reduce.matches) { c.insertAdjacentHTML('beforeend', '<span class="lx-tk">' + ck + '</span>'); buzz(12); setTimeout(() => { const k = c.querySelector('.lx-tk'); if (k) k.remove(); }, 1700); }
    return r;
  };
  /* Track: the state pill rings once when tracking starts or stops (the dot itself never pulses). */
  const tp = $('#tracker-status-pill'), bare = c => (c || '').replace(' lx-chg', '');
  if (tp) new MutationObserver(ms => { const c = tp.className; if (c.indexOf('lx-chg') < 0 && !reduce.matches && bare(ms[0].oldValue) !== c) { tp.classList.add('lx-chg'); setTimeout(() => tp.classList.remove('lx-chg'), 900); } })
    .observe(tp, { attributes: true, attributeFilter: ['class'], attributeOldValue: true });
  /* Silence: script.js chimes and ticks in calm flows; mute them unless an SOS is live (siren, ringtone, warning beeps untouched). */
  ['playSuccessSound', 'playAlertChime', 'playTimerTick'].forEach(n => { const f = window[n]; if (typeof f === 'function') window[n] = function () { if ($('#sos-active:not(.hidden)')) return f.apply(this, arguments); }; });
  paint();
  shield(); {const m=document.querySelector('meta[name="theme-color"]'),M={'#120E24':'#07060F','#F6F4FF':'#FBF8FF'},f=()=>{const v=M[(m.content||'').toUpperCase()];if(v)m.content=v};if(m){f();new MutationObserver(f).observe(m,{attributes:true,attributeFilter:['content']})}}
})();
