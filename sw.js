/* Service worker.
 * - App files (html, js, css, manifest, icons): network first, revalidated every time, so updates
 *   show up on the next open. Falls back to the cached copy when offline.
 * - Models and the ONNX runtime: cache first. They are large and their URLs never change content
 *   (bump MODEL_CACHE when a model file changes). After the first visit the app starts offline.
 */
const SHELL_CACHE = 'ab3ath-shell-v38'; // v38: safe start-up on every iPhone
const MODEL_CACHE = 'ab3ath-models-v6'; // v6: OSNet-AIN outfit model, SCRFD (drops yunet, osnet x0.25)
const RUNTIME_CACHE = 'ab3ath-runtime-v2'; // v2: the lighter GPU build (drops the 29 MB one)
const KEEP = [SHELL_CACHE, MODEL_CACHE, RUNTIME_CACHE];

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) if (!KEEP.includes(name)) await caches.delete(name);
    await self.clients.claim();
  })());
});

async function cacheFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(request, { ignoreSearch: true });
  if (hit) return hit;
  const res = await fetch(request);
  if (res.ok || res.type === 'opaque') cache.put(plainKey(request), res.clone()).catch(() => {});
  return res;
}

/* Cross-origin isolation lets the CPU fallback use several threads (SharedArrayBuffer).
 * GitHub Pages cannot send these headers, so the service worker adds them to our own
 * pages and scripts. Everything else we load (jsDelivr) already allows cross-origin use. */
function isolate(res) {
  if (!res || res.status === 0 || res.type === 'opaque') return res;
  const headers = new Headers(res.headers);
  headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
  headers.set('Cross-Origin-Resource-Policy', 'same-origin');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

/** One cache entry per file: app.js?v=7 and app.js?v=8 share the key app.js, so the cache never grows. */
function plainKey(request) {
  const u = new URL(request.url);
  return u.origin + u.pathname;
}

async function networkFirst(request) {
  const cache = await caches.open(SHELL_CACHE);
  try {
    const res = await fetch(request, { cache: 'no-cache' });
    if (res.ok) cache.put(plainKey(request), res.clone()).catch(() => {});
    return isolate(res);
  } catch (err) {
    const hit = await cache.match(request, { ignoreSearch: true });
    if (hit) return isolate(hit);
    if (request.mode === 'navigate') {
      const index = await cache.match('./', { ignoreSearch: true }) || await cache.match('index.html', { ignoreSearch: true });
      if (index) return isolate(index);
    }
    throw err;
  }
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin === self.location.origin) {
    if (url.pathname.includes('/testphotos/')) return;
    if (url.pathname.includes('/models/')) { event.respondWith(cacheFirst(req, MODEL_CACHE).then(isolate)); return; }
    event.respondWith(networkFirst(req));
    return;
  }
  if (url.hostname === 'cdn.jsdelivr.net' && url.pathname.includes('/onnxruntime-web@')) {
    event.respondWith(cacheFirst(req, RUNTIME_CACHE));
  }
});
