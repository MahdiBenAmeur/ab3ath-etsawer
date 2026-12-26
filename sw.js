/* Service worker: the app opens fast and works offline after the first visit.
 * - The app's own files carry their version in the address (app.js?v=58), so a saved copy is always the right one and
 *   needs no network. All of them are saved together when a new version arrives, so versions never mix.
 * - The page itself comes from the network, so updates show up on the next open; when the connection is slow (2.5 s)
 *   or gone, the saved page opens instead.
 * - It starts after the scanners on a first visit (startServiceWorker in app.js), so nothing waits for it.
 * - Models and the ONNX runtime: saved once, by the scanner itself (fetchModel in engine/worker.js, which has the same cache
 *   names). They are large and their addresses never change content (bump MODEL_CACHE when a model file changes).
 */
const V = '83'; // the release (lab/release.py sets it everywhere)
const SHELL_CACHE = 'ab3ath-shell-' + V;
const MODEL_CACHE = 'ab3ath-models-v6'; // v6: OSNet-AIN outfit model, SCRFD (drops yunet, osnet x0.25)
const RUNTIME_CACHE = 'ab3ath-runtime-v2';
const SHELL = ['./', ...['app.js', 'styles.css', 'engine/scanner.js', 'engine/group.js', 'engine/worker.js', 'engine/gpu.js', 'engine/gpu.json', 'engine/heic.js', 'engine/copies.js', 'engine/keep.js', 'engine/small.js', 'engine/jpeg.js', 'engine/oldphone.js'].map((f) => `${f}?v=${V}`)];

const EXTRAS = [...['inter-latin', 'inter-800-solid'].map((f) => `assets/fonts/${f}.woff2`), ...['amira', 'hamza', 'ines', 'karim', 'mehdi', 'nour', 'sarra', 'youssef'].map((f) => `assets/avatars/${f}.svg`), 'manifest.webmanifest', 'icons/icon-180.png', 'icons/icon-192.png'];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL_CACHE);
    await cache.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })));
    await Promise.all(EXTRAS.map((u) => cache.add(u).catch(() => {}))); // the page has them already: they come from the browser's own cache
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    // the version before this one stays: a page that is still open may need its files
    const shells = (await caches.keys()).filter((n) => n.startsWith('ab3ath-shell-') && n !== SHELL_CACHE);
    const keep = [SHELL_CACHE, MODEL_CACHE, RUNTIME_CACHE, shells[shells.length - 1]];
    for (const name of await caches.keys()) if (name.startsWith('ab3ath-') && !keep.includes(name)) await caches.delete(name);
    const runtimes = await caches.open(RUNTIME_CACHE); // 18 to 29 MB that the graphics mode needed before build 64
    for (const r of await runtimes.keys()) if (/jspi|asyncify/.test(r.url)) await runtimes.delete(r);
    const models = await caches.open(MODEL_CACHE); // replaced by smaller files. (They stay on the server for a while, for pages that are still open.)
    for (const old of ['scrfd.onnx', 'yolox_nano.onnx']) await models.delete(new URL('models/' + old, self.registration.scope).href);
    await self.clients.claim();
  })());
});

const plain = (url) => url.split(/[?#]/)[0];
/** Our own version first: the one before it may still be there. */
const find = async (key) => (await (await caches.open(SHELL_CACHE)).match(key)) || caches.match(key);

/** Saved copy, or fetch it and save it. */
async function saved(request, cacheName, key = request) {
  const hit = await find(key);
  if (hit) return hit;
  const res = await fetch(request);
  if (res.ok || res.type === 'opaque') (await caches.open(cacheName)).put(key, res.clone()).catch(() => {});
  return res;
}

/** Network, unless it is slow or gone and there is a saved copy. */
async function fresh(request, key) {
  const net = fetch(request, { cache: 'no-cache' }).then(async (res) => {
    if (res.ok) (await caches.open(SHELL_CACHE)).put(key, res.clone()).catch(() => {});
    return res;
  });
  const old = await find(key) || (request.mode === 'navigate' && await find('./'));
  if (!old) return net;
  return Promise.race([net.catch(() => old), new Promise((r) => setTimeout(() => r(old), 2500))]);
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (req.cache === 'no-store') return; // the scanner is downloading and saves the file itself
  if (url.origin === self.location.origin) {
    if (url.pathname.includes('/testphotos/')) return;
    if (url.pathname.includes('/models/')) event.respondWith(saved(req, MODEL_CACHE, plain(req.url)));
    else if (url.searchParams.has('v')) event.respondWith(saved(req, SHELL_CACHE));
    else if (/\/(assets|icons)\//.test(url.pathname)) event.respondWith(saved(req, SHELL_CACHE, plain(req.url))); // fonts, faces, icons
    else event.respondWith(fresh(req, plain(req.url)));
  } else if (url.hostname === 'cdn.jsdelivr.net' && url.pathname.includes('/onnxruntime-web@')) {
    event.respondWith(saved(req, RUNTIME_CACHE, plain(req.url)));
  }
});
