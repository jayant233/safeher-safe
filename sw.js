/* SafeHer service worker. Lie-fi resilient network-first (3 s timeout -> instant cached app shell fallback, background refresh). */
const V = 'safeher-v51';
const NET_TIMEOUT_MS = 3000;
const SHELL = [
  './',
  'index.html',
  'style.css',
  'polish.css',
  'luxe.css?v=51',
  'luxe.js',
  'script.js?v=51',
  'telegram.js?v=51',
  'ui.js?v=51',
  'sos-engine.js?v=51',
  'sos-alerts.js?v=51',
  'manifest.webmanifest',
  'icons/icon-192.png',
  'icons/icon-512.png'
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(V).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(x => x !== V && x !== 'safeher-vosk-v1').map(x => caches.delete(x))))
      .then(() => self.clients.claim())
  );
});

function cachePut(req, res) {
  if (!res || (!res.ok && res.type !== 'opaque')) return;
  const cp = res.clone();
  caches.open(V).then(c => c.put(req, cp)).catch(() => {});
}

self.addEventListener('fetch', e => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== 'GET') return;
  const own = u.origin === location.origin, font = /fonts\.(googleapis|gstatic)\.com$/.test(u.hostname);
  if (!own && !font) return; // never cache third-party APIs (translation, SMS, maps)
  if (own && u.pathname.indexOf('/api/') !== -1) return; // Telegram & SMS APIs must always be live

  if (font) {
    e.respondWith(caches.match(r).then(hit => hit || fetch(r).then(res => { cachePut(r, res); return res; })));
    return;
  }

  /* Own origin: race live fetch against a 3 s lie-fi timeout so weak cellular never stalls app boot. */
  e.respondWith((async () => {
    const cached = await caches.match(r).then(hit => hit || (r.mode === 'navigate' ? caches.match('index.html') : undefined));
    const netPromise = fetch(r, { cache: 'no-cache' }).then(res => {
      cachePut(r, res);
      return res;
    });

    if (!cached) {
      return netPromise;
    }

    let timerId;
    const timeoutPromise = new Promise(resolve => { timerId = setTimeout(() => resolve(null), NET_TIMEOUT_MS); });
    try {
      const winner = await Promise.race([netPromise.catch(() => null), timeoutPromise]);
      clearTimeout(timerId);
      if (winner) return winner;
      /* Keep background refresh alive if network is slow */
      e.waitUntil(netPromise.catch(() => {}));
      return cached;
    } catch (err) {
      clearTimeout(timerId);
      return cached;
    }
  })());
});
