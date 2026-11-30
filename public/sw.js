// Pillion service worker: makes the app installable and lets the shell open instantly / offline.
// Strategy: our own files are served from cache instantly and refreshed in the background
// (the free host can take ~a minute to wake, and the app shouldn't hang on a blank screen meanwhile;
// updates show up on the next launch). Versioned CDN assets cache-first, map tiles cached as you
// browse, and /api (live data) is never cached.
const VERSION = 'pillion-v3';
const SHELL = [
  '/', '/index.html', '/app.js', '/geo.js', '/styles.css', '/manifest.webmanifest',
  '/icons/icon-192.png', '/icons/icon-512.png', '/icons/apple-touch-icon.png',
  'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css',
  'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js',
];
const TILE_CACHE = 'pillion-tiles';
const MAX_TILES = 400;

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key !== VERSION && key !== TILE_CACHE) await caches.delete(key);
    await self.clients.claim();
  })());
});

async function trimTiles() {
  const cache = await caches.open(TILE_CACHE);
  const keys = await cache.keys();
  for (const k of keys.slice(0, Math.max(0, keys.length - MAX_TILES))) await cache.delete(k);
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  if (url.origin === self.location.origin) {
    if (url.pathname.startsWith('/api/')) return; // live data: always network
    event.respondWith((async () => {
      const cache = await caches.open(VERSION);
      const cached = await cache.match(req, { ignoreSearch: true })
        || (req.mode === 'navigate' ? await cache.match('/index.html') : undefined);
      const fresh = fetch(req).then((res) => {
        if (res.ok) cache.put(req, res.clone());
        return res;
      });
      if (cached) {
        event.waitUntil(fresh.catch(() => { /* offline or waking up: cached copy is fine */ }));
        return cached;
      }
      return fresh;
    })());
    return;
  }

  if (url.hostname === 'tile.openstreetmap.org') {
    event.respondWith((async () => {
      const cache = await caches.open(TILE_CACHE);
      const hit = await cache.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok || res.type === 'opaque') { cache.put(req, res.clone()); trimTiles(); }
      return res;
    })());
    return;
  }

  if (url.hostname === 'unpkg.com') {
    event.respondWith(caches.match(req).then((hit) => hit || fetch(req)));
  }
});
