// Pass-through service worker: makes the site installable as an app. Nothing is cached,
// so pages and API data are always fresh.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});
