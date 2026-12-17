// Service Worker de limpeza: remove caches antigos e se desregistra.
// O app nao precisa de SW para funcionar; isso evita servir HTML velho do cache.
self.addEventListener('install', (ev) => { self.skipWaiting(); });

self.addEventListener('activate', (ev) => {
  ev.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.map((k) => caches.delete(k))))
      .then(() => self.registration.unregister())
      .then(() => self.clients.matchAll())
      .then((clients) => clients.forEach((c) => c.navigate(c.url)))
      .catch(() => {})
  );
});
