// Bump this on every deploy that touches a cached file — changing this string changes
// the byte content of sw.js itself, which is what makes the browser notice there's a
// new service worker to install (comparing cached shell contents alone doesn't).
const CACHE = 'daily-shell-v4';
const SHELL = [
  './',
  './index.html',
  './style.css',
  './js/dates.js',
  './js/model.js',
  './js/sync.js',
  './js/notify.js',
  './js/app.js',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png'
];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)));
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
  );
  self.clients.claim();
});

// Network-first for the app shell: always try to fetch the latest version while online,
// and only fall back to the cached copy if the network request fails (i.e. offline).
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  // Never cache GitHub API calls — always go to network so data stays fresh.
  if (url.hostname === 'api.github.com') return;
  if (event.request.method !== 'GET') return;

  event.respondWith(
    // cache: 'no-cache' revalidates with the server instead of trusting the browser's HTTP
    // cache, so a fresh deploy is picked up on the next open rather than minutes later.
    fetch(event.request, { cache: 'no-cache' })
      .then(res => {
        if (res.ok) caches.open(CACHE).then(c => c.put(event.request, res.clone()));
        return res;
      })
      .catch(() => caches.match(event.request, { ignoreSearch: true }))
  );
});

// ---------- Push notifications (morning summary) ----------
// iOS requires every push to show a notification, so always show one.
self.addEventListener('push', event => {
  let msg = {};
  try { msg = event.data ? event.data.json() : {}; } catch (e) { msg = { body: event.data ? event.data.text() : '' }; }
  event.waitUntil(self.registration.showNotification(msg.title || 'Daily', {
    body: msg.body || 'Open Daily to see today’s tasks.',
    tag: msg.tag || 'daily-summary',
    icon: 'icons/icon-192.png',
    badge: 'icons/icon-192.png'
  }));
});

// Tapping the notification opens (or focuses) the app.
self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    for (const c of list) if ('focus' in c) return c.focus();
    return self.clients.openWindow('./');
  }));
});
