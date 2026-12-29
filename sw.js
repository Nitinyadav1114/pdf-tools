const CACHE_NAME = 'pdf-tools-2026.12.28.00007';
const ASSETS_TO_CACHE = [
  './',
  './index.html',
  './manifest.json',
  './version.json',
  './assets/css/bundle.min.css',
  './assets/js/app.js',
  './assets/js/worker.js',
  './assets/js/core/engine-loader.js',
  './assets/js/core/device-profile.js',
  './assets/js/core/worker-pool.js',
  './assets/js/core/state.js',
  './assets/js/core/dom.js',
  './assets/js/core/utils.js',
  './assets/js/core/validators.js',
  './assets/js/core/zip-builder.js',
  './assets/js/core/pipeline-progress.js',
  './assets/js/core/tactile-feedback.js',
  './assets/js/core/lightbox.js',
  './assets/js/core/confetti.js',
  './assets/js/core/pwa.js',
  './assets/js/core/counter.js',
  './assets/js/tabs/tab-home.js',
  './assets/js/tabs/tab-merge.js',
  './assets/js/tabs/tab-remove.js',
  './assets/js/tabs/tab-slides.js',
  './assets/js/tabs/tab-invert.js',
  './assets/js/tabs/tab-compress.js',
  './assets/js/tabs/tab-images.js',
  './assets/js/tabs/tab-pdftoimages.js',
  './assets/js/tabs/tab-split.js',
  './assets/vendor/pdf-lib.min.js',
  './assets/vendor/pdf.min.js',
  './assets/vendor/pdf.worker.min.js',
  './assets/vendor/sortable.min.js',
  './assets/icon.png',
  './assets/icon.ico',
  './assets/og-preview.png'
];

function stripQueryForSameOrigin(requestUrl) {
  const url = new URL(requestUrl);
  if (url.origin === self.location.origin) {
    url.search = '';
  }
  return url.toString();
}

// Install: Pre-cache all core production assets
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      await Promise.allSettled(
        ASSETS_TO_CACHE.map((url) =>
          cache.add(url).catch((err) => {
            console.warn(`[ServiceWorker] Failed to pre-cache asset ${url}:`, err);
          })
        )
      );
    }).then(() => self.skipWaiting())
  );
});

// Activate: Purge obsolete caches and claim clients immediately
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME)
          .map((key) => {
            console.log(`[ServiceWorker] Deleting old cache: ${key}`);
            return caches.delete(key);
          })
      );
    }).then(() => self.clients.claim())
  );
});

// Fetch: Optimized Multi-Tier Caching Strategy
self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;

  const url = new URL(event.request.url);
  // Only handle http / https schemes
  if (!url.protocol.startsWith('http')) return;

  // Do not let root-scoped production SW intercept /preview/ staging requests
  if (url.pathname.includes('/preview/') && !self.registration.scope.includes('/preview/')) {
    return;
  }

  // Bypass third-party analytics beacons so they always go straight to the network
  if (url.hostname.includes('cloudflareinsights.com') || url.hostname.includes('cloudflare.com')) {
    return;
  }

  // Keep version.json fresh via Network-First (with offline cache fallback)
  if (url.origin === self.location.origin && url.pathname.endsWith('/version.json')) {
    event.respondWith(
      fetch(event.request)
        .then((networkResponse) => {
          if (networkResponse && networkResponse.status === 200) {
            const clone = networkResponse.clone();
            event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.put('./version.json', clone)));
          }
          return networkResponse;
        })
        .catch(async () => (await caches.match('./version.json')) || new Response('{}', { status: 503, headers: { 'Content-Type': 'application/json' } }))
    );
    return;
  }

  // Immutable vendor scripts (Cache-First without unnecessary background network roundtrips)
  const isVendorImmutable = url.pathname.includes('/assets/vendor/') ||
    url.pathname.endsWith('pdf-lib.min.js') ||
    url.pathname.endsWith('pdf.min.js') ||
    url.pathname.endsWith('pdf.worker.min.js') ||
    url.pathname.endsWith('sortable.min.js');

  const cacheKey = url.origin === self.location.origin ? stripQueryForSameOrigin(event.request.url) : event.request;

  event.respondWith(
    caches.match(cacheKey, { ignoreSearch: true }).then((cachedResponse) => {
      if (cachedResponse) {
        if (isVendorImmutable) {
          return cachedResponse;
        }

        // Stale-While-Revalidate using normalized cache key to avoid ?v= duplicates
        event.waitUntil(
          fetch(event.request)
            .then((networkResponse) => {
              if (networkResponse && networkResponse.status === 200 && (networkResponse.type === 'basic' || networkResponse.type === 'cors')) {
                const clone = networkResponse.clone();
                return caches.open(CACHE_NAME).then((cache) => cache.put(cacheKey, clone));
              }
            })
            .catch(() => {})
        );
        return cachedResponse;
      }

      // Cache miss: fetch from network with normalized cache storage
      return fetch(event.request)
        .then((networkResponse) => {
          if (!networkResponse || networkResponse.status !== 200) {
            return networkResponse;
          }
          const clone = networkResponse.clone();
          event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.put(cacheKey, clone)));
          return networkResponse;
        })
        .catch(async () => {
          if (event.request.mode === 'navigate') {
            const cachedIndex = await caches.match('./index.html');
            if (cachedIndex) return cachedIndex;
            const cachedRoot = await caches.match('./');
            if (cachedRoot) return cachedRoot;
            return (await caches.match('index.html')) || Response.error();
          }
          return Response.error();
        });
    })
  );
});
