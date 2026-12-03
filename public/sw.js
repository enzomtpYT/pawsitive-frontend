// Pawsitive offline-first Service Worker
const SHELL_CACHE = 'pawsitive-shell-v2';
const ASSET_CACHE = 'pawsitive-assets-v2';
const CURRENT_CACHES = new Set([SHELL_CACHE, ASSET_CACHE]);

const SHELL_ASSETS = [
  '/',
  '/index.html',
  '/manifest.json',
  '/pawsitive_icon.png',
  '/icon-192.png',
  '/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll(SHELL_ASSETS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((k) => !CURRENT_CACHES.has(k)).map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

function isNetworkOnlyPath(pathname) {
  return (
    pathname.startsWith('/api/') ||
    pathname.startsWith('/oauth2/') ||
    pathname === '/health' ||
    pathname.startsWith('/auth/callback')
  );
}

function isCacheFirstAsset(pathname) {
  return (
    pathname.startsWith('/assets/') ||
    pathname.startsWith('/emojis/') ||
    /\.(?:js|css|woff2?|png|svg|ico|webp|jpg|jpeg)$/i.test(pathname) ||
    pathname === '/manifest.json'
  );
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // 1. Network-Only for API, OAuth, and health endpoints
  if (isNetworkOnlyPath(url.pathname)) {
    return;
  }

  // 2. Cache-First for hashed build assets & static icons
  if (isCacheFirstAsset(url.pathname)) {
    event.respondWith(
      caches.open(ASSET_CACHE).then(async (cache) => {
        const cached = await cache.match(request);
        if (cached) return cached;
        const response = await fetch(request);
        if (response && response.ok && response.type === 'basic') {
          void cache.put(request, response.clone());
        }
        return response;
      }),
    );
    return;
  }

  // 3. Network-First with app-shell fallback for HTML navigations
  if (request.mode === 'navigate' || (request.headers.get('accept') || '').includes('text/html')) {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.ok && response.type === 'basic') {
            const copy = response.clone();
            void caches.open(SHELL_CACHE).then((cache) => cache.put('/', copy));
          }
          return response;
        })
        .catch(async () => {
          const cache = await caches.open(SHELL_CACHE);
          return (
            (await cache.match(request)) ||
            (await cache.match('/')) ||
            (await cache.match('/index.html'))
          );
        }),
    );
  }
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ('focus' in client) {
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow('/');
      }
    }),
  );
});
