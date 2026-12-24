/* SafeHer service worker. Network-first for app shell so updates apply on the first reload, with offline cache fallback. */
const V = 'safeher-v50';
const SHELL = ['./', 'index.html', 'style.css', 'polish.css', 'luxe.css?v=50', 'luxe.js', 'script.js', 'telegram.js?v=50', 'ui.js?v=50', 'sos-engine.js', 'sos-alerts.js', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(V).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x !== V).map(x => caches.delete(x)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== 'GET') return;
  const own = u.origin === location.origin, font = /fonts\.(googleapis|gstatic)\.com$/.test(u.hostname);
  if (!own && !font) return; // never cache APIs (translation, SMS, maps)
  if (own && u.pathname.indexOf('/api/') !== -1) return; // Telegram API & webhook must always be live
  if (font) {
    e.respondWith(caches.match(r).then(hit => hit || fetch(r).then(res => {
      if (res && (res.ok || res.type === 'opaque')) { const cp = res.clone(); caches.open(V).then(c => c.put(r, cp)); }
      return res;
    })));
    return;
  }
  /* Own origin: network-first so fresh JS/CSS/HTML load immediately, offline falls back to cache. */
  e.respondWith(fetch(r, { cache: 'no-cache' }).then(res => {
    if (res && (res.ok || res.type === 'opaque')) { const cp = res.clone(); caches.open(V).then(c => c.put(r, cp)); }
    return res;
  }).catch(() => caches.match(r).then(hit => hit || (r.mode === 'navigate' ? caches.match('index.html') : undefined))));
});
