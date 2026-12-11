// sw.js: makes the app work with no signal.
// App files: served from cache, refreshed in the background when online.
// Imagery tiles: cache-first, so anything downloaded or already viewed works offline.
const SHELL = 'gg-shell-v7', TILES = 'gg-tiles-v1';
const FILES = ['./', './index.html', './style.css', './app.js', './db.js', './geo.js', './courses/index.js', './courses/albany.js', './courses/lubbock-cc.js', './courses/meadowbrook-canyon.js',
  './courses/rawls.js', './courses/acc-north.js', './courses/maxwell.js', './courses/acc-south.js', './courses/shady-oaks.js',
  './manifest.json', './icons/icon.svg', './icons/icon-180.png', './icons/icon-512.png'];

self.addEventListener('install', e => e.waitUntil(caches.open(SHELL).then(c => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(
  caches.keys().then(ks => Promise.all(ks.filter(k => k !== SHELL && k !== TILES).map(k => caches.delete(k)))).then(() => self.clients.claim())));

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.hostname === 'server.arcgisonline.com') {
    e.respondWith(caches.open(TILES).then(async c => {
      const hit = await c.match(req.url);
      if (hit) return hit;
      const r = await fetch(req.url, { mode: 'no-cors' });
      c.put(req.url, r.clone());
      return r;
    }));
    return;
  }
  if (url.origin !== location.origin) return;
  e.respondWith(caches.open(SHELL).then(async c => {
    const hit = await c.match(req, { ignoreSearch: true });
    const net = fetch(req).then(r => { if (r.ok) c.put(req, r.clone()); return r; }).catch(() => hit);
    return hit || net;
  }));
});
