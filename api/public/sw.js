// Service worker cache bypass and uninstaller
self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.map((k) => caches.delete(k))))
      .then(() => self.registration.unregister().catch(() => {}))
      .catch(() => {})
  );
});

self.addEventListener('fetch', (event) => {
  event.respondWith(fetch(event.request));
});
