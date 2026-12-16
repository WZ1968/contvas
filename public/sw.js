// Service Worker minimo: cache do shell para abrir offline
const CACHE = 'contvas-v6';
const SHELL = ['/', '/index.html', '/manifest.json'];

self.addEventListener('install', (ev) => {
  ev.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (ev) => {
  ev.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (ev) => {
  const url = new URL(ev.request.url);

  // API sempre da rede (dados ao vivo)
  if (url.pathname.startsWith('/api/')) return;

  // Shell: cache primeiro, depois rede
  ev.respondWith(
    caches.match(ev.request).then((r) => r || fetch(ev.request).then((resp) => {
      const copy = resp.clone();
      caches.open(CACHE).then((c) => c.put(ev.request, copy)).catch(() => {});
      return resp;
    }).catch(() => caches.match('/index.html')))
  );
});

