/* SafeHer luxe.js: View-Transition tab changes, SOS pill, Shield ring (4 real signals), soft haptics, pause-when-hidden. Only new behaviour: the SOS pill clicks the existing #sos-btn. */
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
    const run = () => { orig.call(window, name); document.body.dataset.lxTab = name; shield(); };
    if (document.startViewTransition && !reduce.matches) { try { document.startViewTransition(run); return; } catch (e) {} }
    run();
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
  shield();
})();
