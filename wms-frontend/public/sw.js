// P0-4 + F-07: Zero-dependency native PWA Service Worker for Cherry WMS PDA offline shell.
// - Never caches /api/* traffic (handled directly by IndexedDB offline outbox queue).
// - Navigation requests and /manifest.webmanifest use Network-First with cache fallback.
// - Hashed Vite static assets (/assets/*) use bounded Cache-First for instant offline boot.

const SHELL_CACHE = 'cherry-wms-shell-v2';
const CORE_SHELL_URLS = ['/', '/index.html', '/manifest.webmanifest', '/vite.svg'];
const MAX_CACHE_ENTRIES = 120;

async function trimCacheEntries(cache) {
  const keys = await cache.keys();
  if (keys.length <= MAX_CACHE_ENTRIES) return;
  const protectedPaths = new Set(CORE_SHELL_URLS);
  let excess = keys.length - MAX_CACHE_ENTRIES;
  for (const request of keys) {
    if (excess <= 0) break;
    try {
      const url = new URL(request.url);
      if (protectedPaths.has(url.pathname)) continue;
    } catch {
      // allow eviction if URL cannot be parsed
    }
    await cache.delete(request);
    excess -= 1;
  }
}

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

  // PWA manifest: Network-First with cache fallback so branding/icon updates roll out promptly
  if (url.pathname === '/manifest.webmanifest') {
    event.respondWith(
      fetch(req)
        .then((resp) => {
          if (resp.ok) {
            const copy = resp.clone();
            caches.open(SHELL_CACHE).then((c) => c.put('/manifest.webmanifest', copy));
          }
          return resp;
        })
        .catch(() => caches.match('/manifest.webmanifest')),
    );
    return;
  }

  // Static assets (/assets/*, JS, CSS, SVG, fonts): Bounded Cache-First
  if (
    url.pathname.startsWith('/assets/') ||
    /\.(?:js|css|svg|png|jpg|jpeg|woff2?)$/i.test(url.pathname)
  ) {
    event.respondWith(
      caches.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req).then((resp) => {
          if (resp.ok) {
            const copy = resp.clone();
            caches.open(SHELL_CACHE).then(async (c) => {
              await c.put(req, copy);
              await trimCacheEntries(c);
            });
          }
          return resp;
        });
      }),
    );
  }
});
