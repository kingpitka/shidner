// Keeps Trail Reports working without a signal. Bump VERSION whenever any file in this folder changes,
// or phones keep the old copy.
const VERSION = 'trail-app-2';
const TILE_CACHE = 'trail-tiles';     // filled here and by "Save this area"; kept across versions
const FILES = ['./', 'trail.js', 'core.js', 'pdf.js', 'score.js', 'guide.js', 'vendor/leaflet.js', 'vendor/leaflet.css', 'vendor/jspdf.umd.min.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png'];

self.addEventListener('install', e => e.waitUntil((async () => {
  const c = await caches.open(VERSION);
  await c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })));
  await self.skipWaiting();
})()));
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith('trail-app-') && k !== VERSION) await caches.delete(k);
  await self.clients.claim();
})()));
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  if (url.origin === location.origin) {
    e.respondWith((async () => await (await caches.open(VERSION)).match(e.request, { ignoreSearch: true }) || fetch(e.request))());
  } else if (url.hostname === 'basemap.nationalmap.gov') {
    e.respondWith(keep(TILE_CACHE, e.request));
  } else if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    e.respondWith(keep('trail-fonts', e.request));
  }
});
async function keep(name, req) {
  const c = await caches.open(name), hit = await c.match(req.url, { ignoreVary: true });
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok || res.type === 'opaque') c.put(req.url, res.clone()).catch(() => {});
  return res;
}
