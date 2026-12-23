// Daybook's service worker: keeps the app on the phone so it opens instantly and works offline,
// and brings in new versions. A new version waits until you tap Update (or close and reopen Daybook).
const VERSION = '1.17.0+9f51694';
const CACHE = 'daybook-' + VERSION;
const FILES = ["./","./app.js","./config.js","./daybook-web.js","./export.js","./fonts/IBMPlexMono-400.woff2","./fonts/IBMPlexMono-500.woff2","./fonts/IBMPlexSans-400.woff2","./fonts/IBMPlexSans-500.woff2","./fonts/IBMPlexSans-600.woff2","./fonts/InstrumentSerif-400.woff2","./fonts/InstrumentSerif-400i.woff2","./fonts/fonts.css","./icons/apple-touch-icon.png","./icons/icon-192.png","./icons/icon-512.png","./icons/icon-maskable-512.png","./index.html","./manifest.webmanifest","./media.js","./notes-core.js","./styles.css","./viewport.js","./web.css"];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)));
});
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});
self.addEventListener('message', (e) => { if (e.data && e.data.type === 'skipWaiting') self.skipWaiting(); });
self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  // Google sign-in and Drive go straight to the network; so does the "is there a new version" file.
  if (req.method !== 'GET' || url.origin !== self.location.origin || url.pathname.endsWith('/version.json')) return;
  e.respondWith((async () => {
    const c = await caches.open(CACHE);
    const hit = await c.match(req, { ignoreSearch: true });
    if (hit) return hit;
    if (req.mode === 'navigate') { const page = await c.match('./index.html'); if (page) return page; }
    return fetch(req);
  })());
});
