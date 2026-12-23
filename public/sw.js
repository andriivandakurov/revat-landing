// Pass-through service worker: makes the site installable as an app. Nothing is cached,
// so pages and API data are always fresh.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});

// Abonement expiry notices from the tracker. Tapping a notice opens the cabinet.
self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { /* plain text or empty: show the default */ }
  event.waitUntil(self.registration.showNotification(data.title || 'Revat Gym', {
    body: data.body || '',
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    data: { url: data.url || '/cabinet/' },
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(self.clients.openWindow(event.notification.data?.url || '/cabinet/'));
});
