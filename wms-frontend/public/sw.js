// P0-4: Zero-dependency native PWA Service Worker for Cherry WMS PDA offline shell.
// - Never caches /api/* traffic (handled directly by IndexedDB offline outbox queue).
// - Navigation requests use Network-First with fallback to cached /index.html.
// - Hashed Vite static assets (/assets/*) use Cache-First for instant offline boot.

const SHELL_CACHE = 'cherry-wms-shell-v1';
const CORE_SHELL_URLS = ['/', '/index.html', '/manifest.webmanifest', '/vite.svg'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll(CORE_SHELL_URLS).catch(() => undefined))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((k) => k !== SHELL_CACHE).map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return; // Never intercept API calls

  // SPA navigation: Network-First, fallback to cached shell when warehouse Wi-Fi drops
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((resp) => {
          if (resp.ok) {
            const copy = resp.clone();
            caches.open(SHELL_CACHE).then((c) => c.put('/index.html', copy));
          }
          return resp;
        })
        .catch(() => caches.match('/index.html').then((r) => r || caches.match('/'))),
    );
    return;
  }

  // Static assets (/assets/*, JS, CSS, SVG, fonts): Cache-First
  if (
    url.pathname.startsWith('/assets/') ||
    /\.(?:js|css|svg|png|jpg|jpeg|woff2?|webmanifest)$/i.test(url.pathname)
  ) {
    event.respondWith(
      caches.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req).then((resp) => {
          if (resp.ok) {
            const copy = resp.clone();
            caches.open(SHELL_CACHE).then((c) => c.put(req, copy));
          }
          return resp;
        });
      }),
    );
  }
});
