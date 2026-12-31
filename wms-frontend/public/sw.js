// P0-4 + F-07 + P1-2: Zero-dependency native PWA Service Worker for Cherry WMS PDA offline shell.
// - Never caches /api/* traffic (handled directly by IndexedDB offline outbox queue).
// - Navigation requests, /manifest.webmanifest, and /pda-precache.json use Network-First with cache fallback.
// - Precaches entry + V4AppLayout + /pda chunks listed in /pda-precache.json at install time and protects them from eviction.
// - Hashed Vite static assets (/assets/*) use bounded Cache-First for instant offline boot.

const SHELL_CACHE = 'cherry-wms-shell-v3';
const PDA_PRECACHE_MANIFEST = '/pda-precache.json';
const CORE_SHELL_URLS = ['/', '/index.html', '/pda', '/manifest.webmanifest', '/vite.svg'];
const MAX_CACHE_ENTRIES = 120;

let inMemoryPrecachePaths = new Set();

async function getProtectedPaths(cache) {
  const protectedPaths = new Set([...CORE_SHELL_URLS, PDA_PRECACHE_MANIFEST, ...inMemoryPrecachePaths]);
  try {
    const manifestResp = await cache.match(PDA_PRECACHE_MANIFEST);
    if (manifestResp) {
      const parsed = await manifestResp.json();
      if (Array.isArray(parsed?.assets)) {
        for (const assetUrl of parsed.assets) {
          if (typeof assetUrl === 'string' && assetUrl.startsWith('/assets/')) {
            protectedPaths.add(assetUrl);
          }
        }
      }
    }
  } catch {
    // ignore malformed or absent precache manifest
  }
  return protectedPaths;
}

async function precachePdaManifest(cache) {
  try {
    const resp = await fetch(PDA_PRECACHE_MANIFEST, { cache: 'no-store' });
    if (!resp.ok) return;
    const copy = resp.clone();
    const parsed = await resp.json();
    await cache.put(PDA_PRECACHE_MANIFEST, copy);
    const list = Array.isArray(parsed?.assets)
      ? parsed.assets.filter((u) => typeof u === 'string' && u.startsWith('/assets/'))
      : [];
    inMemoryPrecachePaths = new Set(list);
    await Promise.allSettled(list.map((assetUrl) => cache.add(assetUrl)));
  } catch {
    // Non-fatal in Vite dev mode or offline install where /pda-precache.json is absent
  }
}

async function trimCacheEntries(cache) {
  const keys = await cache.keys();
  if (keys.length <= MAX_CACHE_ENTRIES) return;
  const protectedPaths = await getProtectedPaths(cache);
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
      .then(async (cache) => {
        await cache.addAll(CORE_SHELL_URLS).catch(() => undefined);
        await precachePdaManifest(cache);
      })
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

  // PWA manifest & PDA precache manifest: Network-First with cache fallback
  if (url.pathname === '/manifest.webmanifest' || url.pathname === PDA_PRECACHE_MANIFEST) {
    event.respondWith(
      fetch(req)
        .then((resp) => {
          if (resp.ok) {
            const copy = resp.clone();
            caches.open(SHELL_CACHE).then((c) => c.put(url.pathname, copy));
          }
          return resp;
        })
        .catch(() => caches.match(url.pathname)),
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
