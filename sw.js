/* Service worker.
 * - App files (html, js, css, manifest, icons): network first, revalidated every time, so updates
 *   show up on the next open. Falls back to the cached copy when offline.
 * - Models and the ONNX runtime: cache first. They are large and their URLs never change content
 *   (bump MODEL_CACHE when a model file changes). After the first visit the app starts offline.
 */
const SHELL_CACHE = 'ab3ath-shell-v1';
const MODEL_CACHE = 'ab3ath-models-v2'; // v2: size-flexible YuNet
const RUNTIME_CACHE = 'ab3ath-runtime-v1';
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
  if (res.ok || res.type === 'opaque') cache.put(request, res.clone()).catch(() => {});
  return res;
}

async function networkFirst(request) {
  const cache = await caches.open(SHELL_CACHE);
  try {
    const res = await fetch(request, { cache: 'no-cache' });
    if (res.ok) cache.put(request, res.clone()).catch(() => {});
    return res;
  } catch (err) {
    const hit = await cache.match(request, { ignoreSearch: true });
    if (hit) return hit;
    if (request.mode === 'navigate') {
      const index = await cache.match('./', { ignoreSearch: true }) || await cache.match('index.html', { ignoreSearch: true });
      if (index) return index;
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
    if (url.pathname.endsWith('.onnx')) { event.respondWith(cacheFirst(req, MODEL_CACHE)); return; }
    event.respondWith(networkFirst(req));
    return;
  }
  if (url.hostname === 'cdn.jsdelivr.net' && url.pathname.includes('/onnxruntime-web@')) {
    event.respondWith(cacheFirst(req, RUNTIME_CACHE));
  }
});
