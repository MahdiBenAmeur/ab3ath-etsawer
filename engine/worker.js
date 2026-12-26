/* ab3ath scanning engine. Runs in a Web Worker so the interface never waits on it.
 *
 * Per photo:
 *   decode (off-thread)  ->  SCRFD finds faces + 5 landmarks  ->  ArcFace: 512-d face fingerprint
 *                        ->  YOLOX-nano finds people          ->  OSNet: 512-d body/outfit fingerprint
 * Faces are linked to the body they sit on, so a person seen from behind in one photo can be
 * matched by outfit to the same person whose face was seen in another photo.
 */
'use strict';

const ORT_VERSION = '1.31.1';
let backend = 'wasm';

/* On the graphics chip the app uses its own small engine (engine/gpu.js). On the processor it is onnxruntime-web, which comes
 * in several builds:
 *   single    One core. From the last release that still had it, and as fast per core as the new one. Its memory grows as
 *             needed; the new one asks for 4 GB of shared address space, which iPhones can refuse.
 *   old       The same without WebAssembly SIMD: iPhones on iOS 15 to 16.3. Slow, but it works.
 *   plain     The current release: the second chance ('safe') when the others fail.
 * Its graphics builds are not used any more: 18 to 29 MB, slower, and Safari 26's compiler spent gigabytes of memory on them,
 * so that the iPhone closed the page (https://bugs.webkit.org/show_bug.cgi?id=304810). */
const CDN = (v) => `https://cdn.jsdelivr.net/npm/onnxruntime-web@${v}/dist/`;
const RUNTIMES = { // bytes: size on the wire, for the progress. size: unpacked. script: the size of js. glue: the size of the small file (.mjs) that goes with the wasm
  plain: { js: 'ort.wasm.min.js', wasm: 'ort-wasm-simd-threaded.wasm', bytes: 3195270, size: 14848852, script: 53796, glue: 24738 },
  single: { js: 'ort.wasm.min.js', wasm: 'ort-wasm-simd.wasm', bytes: 1804003, size: 10595041, script: 142930, v: '1.18.0', inline: true },
  old: { js: 'ort.wasm.min.js', wasm: 'ort-wasm.wasm', bytes: 1719964, size: 9758086, script: 142930, v: '1.18.0', inline: true },
};
let runtime = 'single';
const cdn = () => CDN(RUNTIMES[runtime].v || ORT_VERSION);
// a function that uses one SIMD instruction: does this browser accept it?
const SIMD = WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]));
const OWN_CANVAS = typeof OffscreenCanvas !== 'undefined';
if (!OWN_CANVAS) importScripts('oldphone.js' + self.location.search); // iPhones before iOS 16.4

/** Picks the build for this browser. mode: 'gpu', 'cpu', or 'safe' (see engine/scanner.js). */
function pickRuntime(opts) {
  backend = opts.mode === 'gpu' ? 'webgpu' : 'wasm';
  runtime = opts.mode === 'gpu' ? 'own' : opts.runtime || (!SIMD ? 'old' : opts.mode === 'safe' ? 'plain' : 'single'); // opts.runtime: device tests
  postMessage({ type: 'step', step: 'runtime', backend, runtime });
}
/** js, mjs: its scripts, which came down next to the models. (Asked for with importScripts, everything else would wait for them.) */
function startRuntime(js, mjs) {
  const local = (bytes) => URL.createObjectURL(new Blob([bytes], { type: 'text/javascript' })), url = local(js);
  try { importScripts(url); } catch (_) { importScripts(cdn() + RUNTIMES[runtime].js); }
  URL.revokeObjectURL(url);
  ort.env.wasm.wasmPaths = mjs ? { mjs: local(mjs), wasm: cdn() + RUNTIMES[runtime].wasm } : cdn();
  ort.env.wasm.numThreads = 1; // several of these workers run side by side
  if (runtime === 'old') ort.env.wasm.simd = false;
  ort.env.logLevel = 'error';
}

const WORK_MAX = 1280;          // working copy of each photo (crops come from here)
let FACE_IN = 640;              // SCRFD input (any multiple of 32)
let readFast = true;            // keep the working copy in CPU memory, so pixel reads are cheap
const PERSON_IN = 416;          // YOLOX input
const FACE_MIN_PX = 20;         // faces narrower than this (on the working copy) are ignored
const FACE_MIN_SCORE = 0.5;
const PERSON_MIN_SCORE = 0.4;
const PERSON_MIN_HEIGHT = 0.14; // fraction of photo height
const THUMB_MAX = 420;
const AVATAR = 176;
const REF = [[38.2946, 51.6963], [73.5318, 51.5014], [56.0252, 71.7366], [41.5493, 92.3655], [70.7299, 92.2041]];
const MEAN = [0.485, 0.456, 0.406], STD = [0.229, 0.224, 0.225];

let sessions = null;
let cancelledUpTo = 0;          // jobs up to this one were stopped by the person

function now() { return performance.now(); }

// Known uncompressed sizes, for a progress bar that is right even when the server compresses
// (content-length is then the compressed size, smaller than what the stream delivers).
const MODEL_BYTES = { 'faces.onnx': 34727, 'faces.q8': 766248, 'r50.onnx': 52385, 'r50.q8': 43765708, 'mbf.onnx': 32816, 'mbf.q8': 3500824, 'people.onnx': 77896, 'people.q8': 1024904, 'osnet_ain.onnx': 137712, 'osnet_ain.q8': 2343332, 'check.json': 17145 };
for (const r of Object.values(RUNTIMES)) MODEL_BYTES[r.wasm] = r.size;

/* Face fingerprint model, picked by the phone, never by the user:
 *   r50  ArcFace ResNet-50 (InsightFace w600k_r50): the accurate one, needs the GPU (~50 ms a face)
 *   mbf  ArcFace MobileFaceNet (InsightFace w600k_mbf): for phones scanning on the CPU (~25 ms a face)
 * Night-out test (dim, blurry, small faces): photos missed 20 (old SFace) -> 6 (r50) / 12 (mbf).
 * Both take a 112x112 aligned face, RGB scaled to [-1, 1]. Weights ship int8 (.q8), rebuilt here. */
let FACE_MODEL = 'r50';

/**
 * Rebuild fp32 weights from the int8 pack (scripts: pack_weights.py).
 * Layout: [u32 header length][header JSON][pad to 4][data]. Each tensor is either raw fp32,
 * or per-output-channel int8: C fp32 scales, then the int8 values (weight = q * scale[channel]).
 * Checked against the originals on real faces: fingerprints agree at cosine >= 0.996 (mbf), 0.9986 (r50). The two finders
 * (faces, people) keep their four most sensitive layers as they were, and their biases make up for the average rounding
 * error: scores differ by 0.002 and 0.005 on average.
 */
function unpackWeights(buf) {
  const dv = new DataView(buf);
  const hl = dv.getUint32(0, true);
  const hdr = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, hl)));
  const base = 4 + hl + ((4 - ((4 + hl) % 4)) % 4);
  const out = new Float32Array(hdr.total / 4);
  for (const t of hdr.t) {
    const o = t.o / 4, n = t.n, p = base + t.p;
    if (t.t === 'f32') { out.set(new Float32Array(buf, p, n), o); continue; }
    const c = t.c, per = n / c;
    const scale = new Float32Array(buf, p, c);
    const q = new Int8Array(buf, p + 4 * c, n);
    for (let ch = 0; ch < c; ch++) {
      const s = scale[ch], start = ch * per;
      for (let i = 0; i < per; i++) out[o + start + i] = q[start + i] * s;
    }
  }
  return new Uint8Array(out.buffer);
}

/**
 * The processor builds cannot read weights from a second file, so they are put back inside the model. An .onnx file is a
 * protobuf: model > field 7 graph > field 5 weights, each with either the numbers in field 9 or the name, offset and
 * length of an outside file in field 13.
 */
function inlineWeights(model, weights) {
  const text = new TextDecoder();
  const varint = (n) => { const o = []; do { const b = n % 128; n = Math.floor(n / 128); o.push(n ? b + 128 : b); } while (n); return Uint8Array.from(o); };
  const fields = (b) => {
    const out = [];
    let p = 0;
    const read = () => { let r = 0, m = 1, x; do { x = b[p++]; r += (x & 127) * m; m *= 128; } while (x > 127); return r; };
    while (p < b.length) {
      const at = p, tag = read(), wire = tag % 8;
      let body = null;
      if (wire === 0) read();
      else if (wire === 1) p += 8;
      else if (wire === 5) p += 4;
      else { const n = read(); body = b.subarray(p, p + n); p += n; }
      out.push({ f: Math.floor(tag / 8), body, raw: b.subarray(at, p) });
    }
    return out;
  };
  const size = (parts) => parts.reduce((s, x) => s + x.length, 0);
  const field = (f, parts) => [varint(f * 8 + 2), varint(size(parts)), ...parts];
  const tensor = (body) => {
    const keep = [], ext = {};
    for (const t of fields(body)) {
      if (t.f === 13) { const kv = fields(t.body); ext[text.decode(kv.find((x) => x.f === 1).body)] = text.decode(kv.find((x) => x.f === 2).body); } else if (t.f !== 14) keep.push(t.raw);
    }
    if (!ext.location) return null;
    const o = Number(ext.offset || 0), n = Number(ext.length);
    return field(5, [...keep, ...field(9, [weights.subarray(o, o + n)])]);
  };
  const parts = [];
  for (const m of fields(model)) {
    if (m.f !== 7) { parts.push(m.raw); continue; }
    const graph = [];
    for (const g of fields(m.body)) graph.push(...((g.f === 5 && tensor(g.body)) || [g.raw]));
    parts.push(...field(7, graph));
  }
  const out = new Uint8Array(size(parts));
  let at = 0;
  for (const x of parts) { out.set(x, at); at += x.length; }
  return out;
}

/* The scanner saves its files on the phone itself; the service worker only hands out what is saved. When the service worker
 * did both at once, Chrome 138 stopped for good after the first 512 KB of a file. */
const SAVED_MODELS = 'ab3ath-models-v6', SAVED_RUNTIME = 'ab3ath-runtime-v2'; // the names in sw.js
const PATIENCE = 8000; // ms without a single byte, then the rest of the file is asked for again
let heard = 0;         // bytes that came in, all files together
let offline = false;   // nothing has come in for a while. What did is kept, and it goes on by itself
const within = (ms, work) => { let t; return Promise.race([work, new Promise((_, no) => { t = setTimeout(() => no(new Error('no answer')), ms); })]).finally(() => clearTimeout(t)); };
const pause = (ms) => new Promise((r) => { const go = () => { clearTimeout(t); removeEventListener('online', go); r(); }, t = setTimeout(go, ms); addEventListener('online', go); });

/** Is this answer the rest of the file from this byte on? GitHub keeps a compressed copy as well, and a browser that says it takes
 *  those gets a piece out of the middle of that one: useless, and near the end there is none.
 *  Then the whole file is asked for. (Chrome only says "failed": see the tries below.) */
function isRest(res, from, size) {
  if (res.status !== 206) return res.status !== 416;
  const range = res.headers.get('content-range'); // other sites may keep it from us
  return !res.headers.get('content-encoding') && (!range || range.replace(/\s+/g, ' ') === `bytes ${from}-${size - 1}/${size}`);
}

/** Does the server answer when it is asked about this file? Costs next to nothing. */
const isThere = (url) => within(PATIENCE, fetch(url, { method: 'HEAD', cache: 'no-store' })).then((r) => r.ok && !/text\/html/.test(r.headers.get('content-type')), () => false);

/** A download that takes its time is kept piece by piece, so somebody who closes the page halfway does not start over.
 *  A fast one is not: that would only be more to write. The pieces go when the whole file is saved. */
const PIECE = 1048576, TAKES_LONG = 4000; // bytes, ms
const pieceOf = (url, i) => `${url}?piece=${i}`;
async function piecesBack(store, url, out) {
  let n = 0;
  try {
    for (; (n + 1) * PIECE <= out.length; n++) {
      const hit = await store.match(pieceOf(url, n)), data = hit && await hit.arrayBuffer();
      if (!data || data.byteLength !== PIECE) break;
      out.set(new Uint8Array(data), n * PIECE);
    }
  } catch (_) { /* then it comes from the network */ }
  return n;
}
/** The first one goes last: while it is there, there may be more. */
async function dropPieces(store, url, size) { for (let i = Math.floor(size / PIECE) - 1; i >= 0; i--) await store.delete(pieceOf(url, i)); }

/** One file: from the phone, or from the network in as many goes as it takes. Party wifi pauses and drops, so a new try goes
 *  on from the byte where the last one stopped. A file of the wrong size is not ours: it may be the wifi's login page.
 *  The runtime can be had from two places. Chrome 138 on Android 8 and 9 sometimes waits a whole minute for the first. */
async function fetchModel(url, onBytes, size = MODEL_BYTES[url.split('/').pop()]) {
  const name = url.split('/').pop();
  let store = null;
  try {
    store = await caches.open(url.startsWith(self.location.origin) ? SAVED_MODELS : SAVED_RUNTIME);
    const hit = await store.match(url), file = hit && await hit.arrayBuffer();
    if (file && file.byteLength === size) {
      if (size > PIECE) store.match(pieceOf(url, 0)).then((left) => left && dropPieces(store, url, size)).catch(() => {}); // the page was closed while they went
      onBytes(size, size); return file;
    }
    if (file) await store.delete(url);
  } catch (_) { /* nothing can be saved here (private tabs in some browsers) */ }
  const out = new Uint8Array(size);
  const from = url.startsWith(self.location.origin) ? [url] : [url, url.replace('https://cdn.jsdelivr.net/npm/', 'https://unpkg.com/')];
  let kept = store ? await piecesBack(store, url, out) : 0; // pieces of this file on the phone
  let got = kept * PIECE, misses = 0, wrong = 0, tries = 0, parts = true, refused = 0, keeping = Promise.resolve();
  const began = performance.now();
  const keep = () => {
    while (store && (kept + 1) * PIECE <= got && got < size) {
      const i = kept++;
      keeping = keeping.then(() => got < size && store.put(pieceOf(url, i), new Response(out.slice(i * PIECE, (i + 1) * PIECE)))).catch(() => {});
    }
  };
  if (got) onBytes(got, size);
  while (got < size) {
    const before = heard, stop = new AbortController();
    const rest = got && parts;
    let at = rest ? got : 0, came = 0;
    try {
      const res = await within(misses < from.length - 1 ? PATIENCE : PATIENCE * 2, fetch(from[tries++ % from.length], { signal: stop.signal, cache: store ? 'no-store' : 'default', headers: rest ? { Range: `bytes=${got}-` } : {} }));
      if (rest && !isRest(res, got, size)) { parts = false; throw new Error('not the rest of the file'); }
      if (!res.ok || /text\/html/.test(res.headers.get('content-type'))) throw new Error('HTTP ' + res.status);
      if (res.status !== 206) at = 0; // this server only does whole files
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await within(PATIENCE, reader.read());
        if (done) break;
        if (at + value.length > size) { got = 0; wrong++; if (store) { await keeping; await dropPieces(store, url, size).catch(() => {}); kept = 0; } throw new Error('too long'); }
        out.set(value, at);
        at += value.length; came += value.length; heard += value.length; offline = false;
        got = Math.max(got, at);
        if (performance.now() - began > TAKES_LONG) keep();
        onBytes(got, size);
      }
      if (at < size) { if (res.status !== 206) wrong++; throw new Error('too short'); }
    } catch (e) {
      stop.abort();
      misses = heard === before ? misses + 1 : 0; // slow is fine, as long as something comes in
      const answered = /^(HTTP|too )/.test(e && e.message);
      if (answered && (misses > 3 || wrong > 3)) throw new Error(`download: ${name}: ${e.message}`);
      if (!answered && misses > 2) offline = true;
      onBytes(got, size); // tells the page we are still here
      await pause(Math.min(6000, 700 * misses * misses));
      if (came) refused = 0;
      else if (rest && parts && await isThere(from[0]) && ++refused > 1) parts = false; // the connection is fine, only the rest cannot be had
    }
  }
  // At once, before anything is waited for: the caller gives this memory away, and Safari 17 only takes its copy when the saving starts
  if (store) {
    store.put(url, new Response(out, { headers: { 'content-type': name.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream', 'content-length': size } }))
      .then(() => keeping).then(() => kept && dropPieces(store, url, size)).catch(() => {}); // (no room for the whole file: the pieces stay, nearly all of it)
  }
  return out.buffer;
}

/** The runtime's own file is as big as the models. The first time, it comes down next to them (instead of after
 *  them, with the progress already at 100%); later the browser starts it straight from its cache. */
async function fetchRuntime(onBytes) {
  const url = cdn() + RUNTIMES[runtime].wasm;
  try { if (self.caches && await caches.match(url)) { onBytes(1, 1); return null; } } catch (_) { /* no cache storage here */ }
  return fetchModel(url, onBytes);
}

/** The 1.18 builds would download that file once more. They get it from us, already compiled. */
async function giveModule(module, bytes) {
  const url = cdn() + RUNTIMES[runtime].wasm, get = self.fetch, start = WebAssembly.instantiate;
  if (!module) {
    module = bytes ? await WebAssembly.compile(bytes)
      : await WebAssembly.compileStreaming(caches.match(url).then((hit) => hit || get(url))).catch(async () => WebAssembly.compile(await fetchModel(url, () => {})));
  }
  self.fetch = (u, o) => (u === url ? Promise.resolve(new Response('')) : get(u, o));
  WebAssembly.instantiateStreaming = async (_, imports) => ({ module, instance: await start(module, imports) });
  return module;
}

/* The test pattern and its right answers (models/check.json, made by lab/make_check.py). A few phones have graphics
 * drivers that finish without an error and return wrong numbers; that would quietly ruin every match. */
function pattern(h, w, rows, lo, hi) {
  const out = new Float32Array(rows * 3 * h * w);
  let o = 0;
  for (let phase = 0; phase < rows; phase++) for (let k = 0; k < 3; k++) for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const v = Math.sin(x * 0.11 + y * 0.03 + k + phase) * Math.cos(y * 0.07 - x * 0.02 - k * 0.5 + phase);
    out[o++] = lo + (v + 1) / 2 * (hi - lo);
  }
  return out;
}
/** How far a model's answer is from the right one: 0 = the same, 1 = unrelated. */
function checkError(data, rows, want) {
  let diff = 0, all = 0;
  const per = data.length / rows;
  for (let r = 0; r < rows; r++) want.rows[r].forEach((v, i) => { const d = data[r * per + i * want.step] - v; diff += d * d; all += v * v; });
  return Math.sqrt(diff / all);
}
const CHECK_MAX = 0.1;

async function warmUp(step, check) {
  if (FACE_IN === 640) await step('det', 'det', pattern(FACE_IN, FACE_IN, 1, -1, 1), [1, 3, FACE_IN, FACE_IN], check.det);
  await step('yolox', 'yolox', pattern(PERSON_IN, PERSON_IN, 1, 0, 255), [1, 3, PERSON_IN, PERSON_IN], check.yolox);
  await step('face', 'face', pattern(112, 112, 1, -1, 1), [1, 3, 112, 112], check[FACE_MODEL]);
  await step('osnet', 'osnet', pattern(256, 128, 1, -2, 2), [1, 3, 256, 128], check.osnet);
}

/* ---------- GPU mode ---------- */
let chip = null;   // the engine of engine/gpu.js, with the four networks
let together = 4;  // faces (and bodies) it reads in one go
const SLOW = 500;  // ms for one face: above that, the processor with its light face model is the faster one

/** Starts the engine and asks it about test pictures with known answers. */
async function startChip(plan, files) {
  for (const half of [true, false]) { // half precision first; a few chips get it wrong
    chip = await Gpu.start(plan, files, { half });
    let worst = 0;
    postMessage({ type: 'step', step: 'warm-up' });
    for (const name of Object.keys(files)) {
      const { inW, inH } = chip.nets[name], want = plan[name].check, n = want.rows.length;
      const [out] = await chip.run([{ net: name, input: Gpu.testPicture(inW, inH, n), n }], true);
      const e = checkError(out, n, want);
      if (!(e <= worst)) worst = e;
    }
    if (worst < CHECK_MAX) {
      const t = now();
      await chip.run([{ net: 'r50', input: Gpu.testPicture(112, 112), n: 1 }]);
      const face = Math.round(now() - t);
      if (face > SLOW) throw new Error(`this graphics chip is slow (${face} ms for a face)`);
      together = face < 120 ? 4 : face < 250 ? 2 : 1; // never more than a second of work waiting: see engine/gpu.js
      chip.dead.catch((e) => postMessage({ type: 'error', message: String(e && e.message || e) }));
      return { worst, face };
    }
    if (!chip.half) throw new Error(`wrong numbers from webgpu (${worst})`);
    chip.close();
  }
}

/** kit: what another scanner already has in hand, so four of them do not load everything four times (see engine/scanner.js):
 *  { module: the compiled runtime, files: { path: bytes } }. Handed on when this one is ready. */
async function init({ base, opts, kit }) {
  const t0 = now();
  const have = (kit && kit.files) || {};
  if (opts.faceIn) FACE_IN = opts.faceIn;
  if (opts.readFast === false) readFast = false;
  pickRuntime(opts);
  FACE_MODEL = opts.faceModel || (backend === 'webgpu' ? 'r50' : 'mbf');
  const gpu = backend === 'webgpu';
  const files = {
    // Each model is two files: its graph, and its weights as int8 per channel, a quarter of the size.
    det: 'models/faces.onnx', detW: 'models/faces.q8',          // SCRFD-500m (InsightFace): faces + 5 landmarks, outputs merged into one
    yolox: 'models/people.onnx', yoloxW: 'models/people.q8',    // YOLOX-nano (Megvii, Apache 2.0): people
    osnet: 'models/osnet_ain.onnx', osnetW: 'models/osnet_ain.q8', // OSNet-AIN x1.0 (MSMT17, MIT): outfit fingerprints
    face: `models/${FACE_MODEL}.onnx`, faceW: `models/${FACE_MODEL}.q8`,
  };
  if (!gpu) { files.check = 'models/check.json'; files.js = cdn() + RUNTIMES[runtime].js; }
  if (!gpu && RUNTIMES[runtime].glue) files.mjs = cdn() + RUNTIMES[runtime].wasm.replace(/wasm$/, 'mjs');
  const progress = gpu ? {} : { runtime: [0, RUNTIMES[runtime].bytes] };
  const sizeOf = (k, f) => (k === 'js' ? RUNTIMES[runtime].script : k === 'mjs' ? RUNTIMES[runtime].glue : MODEL_BYTES[f.split('/').pop()]);
  for (const [k, f] of Object.entries(files)) progress[k] = [0, sizeOf(k, f)];
  const report = () => {
    let got = 0, total = 0;
    for (const p of Object.values(progress)) { got += p[0]; total += p[1]; }
    postMessage({ type: 'loading', got, total, offline });
  };
  const coming = {};
  for (const [k, f] of Object.entries(files)) {
    coming[k] = have[f] ? Promise.resolve(have[f]) : fetchModel(new URL(f, base).href, (g, t) => { progress[k] = [g, t]; report(); }, sizeOf(k, f));
    coming[k].catch(() => {}); // reported where it is awaited
    if (opts.share) coming[k].then((b) => { have[f] = b; }, () => {});
  }
  if (gpu) {
    importScripts('gpu.js' + self.location.search);
    const plan = await (await fetch('gpu.json' + self.location.search)).json();
    const { worst, face } = await startChip(plan, { faces: { onnx: coming.det, pack: coming.detW }, people: { onnx: coming.yolox, pack: coming.yoloxW }, r50: { onnx: coming.face, pack: coming.faceW }, osnet_ain: { onnx: coming.osnet, pack: coming.osnetW } });
    if (opts.helpers !== 0) startHelpers(opts.helpers || 2);
    const all = now() - t0;
    postMessage({ type: 'ready', kit: null, stats: { backend, runtime: `own ${chip.half ? 'f16' : 'f32'}`, model: FACE_MODEL, downloadMs: Math.round(all - chip.madeMs), createMs: chip.madeMs, warmupMs: face, threads: 1, check: +worst.toPrecision(2) } });
    return;
  }
  firstPicture();
  let module = kit && kit.module;
  const compiled = module ? Promise.resolve(null) : fetchRuntime((g, t) => { progress.runtime = [g / t * RUNTIMES[runtime].bytes, RUNTIMES[runtime].bytes]; report(); });
  compiled.catch(() => {});
  startRuntime(await coming.js, await coming.mjs);
  const wasm = await compiled;
  if (RUNTIMES[runtime].inline) module = await giveModule(module, wasm);
  else if (wasm) ort.env.wasm.wasmBinary = wasm;

  // Each model is set up as soon as it is here, the big one last, so the work overlaps with the download.
  sessions = {};
  let tCreate = 0;
  for (const k of ['det', 'yolox', 'osnet', 'face']) {
    let graph = await coming[k];
    const so = { executionProviders: ['wasm'], graphOptimizationLevel: 'all' };
    const data = unpackWeights(await coming[k + 'W']);
    if (RUNTIMES[runtime].inline) { graph = inlineWeights(new Uint8Array(graph), data); giveBack(data); }
    else so.externalData = [{ path: files[k].split('/').pop().replace('.onnx', '.weights'), data }];
    const t = now();
    postMessage({ type: 'step', step: 'setup ' + k });
    sessions[k] = await ort.InferenceSession.create(graph, so);
    if (RUNTIMES[runtime].inline) giveBack(graph); // (the runtime has its own copy)
    tCreate += now() - t;
    delete coming[k]; delete coming[k + 'W'];
  }
  ort.env.wasm.wasmBinary = undefined;
  const check = JSON.parse(new TextDecoder().decode(await coming.check));
  const tLoad = now() - t0 - tCreate;

  // Warm-up, so the first real photo is not slow, with the test pattern, so a processor or browser that miscounts is caught.
  // A scanner that got the compiled runtime from another one skips it: that one already checked the very same code.
  const t1 = now();
  const warm = {};
  let worst = 0;
  const step = async (k, model, input, shape, want, rows = 1) => {
    const t = now();
    postMessage({ type: 'step', step: 'warm-up ' + k });
    const feeds = {}; feeds[sessions[model].inputNames[0]] = new ort.Tensor('float32', input, shape);
    const out = await sessions[model].run(feeds);
    const err = checkError(out[Object.keys(out)[0]].data, rows, want);
    warm[k] = Math.round(now() - t);
    if (!(err < worst)) worst = err;
    if (!(err < CHECK_MAX)) throw new Error(`wrong numbers from ${backend} (${k}: ${err})`);
  };
  if (!(kit && kit.module)) await warmUp(step, check);
  const tWarm = now() - t1;
  prof.warm = warm;
  sideBySide = !!opts.share;
  postMessage({
    type: 'ready',
    kit: opts.share ? { module, files: have } : null,
    stats: { backend, runtime, model: FACE_MODEL, downloadMs: Math.round(tLoad), createMs: Math.round(tCreate), warmupMs: Math.round(tWarm), threads: ort.env.wasm.numThreads, check: +worst.toPrecision(2) },
  }, opts.share ? Object.values(have) : []);
}

// ---------- image helpers ----------
function canvas(w, h) { return new OffscreenCanvas(w, h); }
/* A photo needs about 18 MB for a moment. Browsers clear away what is no longer used when they feel like it, and Chrome 138, the last one for
 * Android 8 and 9, felt like it too late: 100 photos took 2.3 GB. So the big pieces are used again for the next photo, or let go by hand. */
const kept = {};
let givesAway = false; // a helper hands its numbers over to the scanner, so it needs new ones every time
function numbers(name, n, most = n) {
  if (givesAway) return new Float32Array(n);
  if (!kept[name] || kept[name].length < n) kept[name] = new Float32Array(most);
  return kept[name].length === n ? kept[name] : kept[name].subarray(0, n);
}
function letGo(c) { if (c.close) c.close(); else c.width = c.height = 1; }
/** Gives a block of bytes back now. Every scanner unpacks 30 MB of numbers and puts them into the models, 30 MB more, and never needs them again.
 *  Browsers before Chrome 114 and Safari 17.4 cannot do that on request: there they are sent to nobody. */
function giveBack({ buffer }) {
  try {
    if (buffer.transfer) { buffer.transfer(0); return; }
    const { port1, port2 } = new MessageChannel();
    port1.postMessage(0, [buffer]); port1.close(); port2.close();
  } catch (_) { /* then the browser clears it away when it likes */ }
}

/** Draws src (w x h) scaled into a size x size square at top-left. Returns its pixels. */
function letterbox(src, w, h, size, fill) {
  const ctx = kept['box' + size] || (kept['box' + size] = canvas(size, size).getContext('2d', { willReadFrequently: true }));
  ctx.fillStyle = fill; ctx.fillRect(0, 0, size, size);
  const r = size / Math.max(w, h);
  ctx.drawImage(src, 0, 0, Math.round(w * r), Math.round(h * r));
  return { data: ctx.getImageData(0, 0, size, size).data };
}

/** RGBA bytes -> CHW float tensor data, in BGR or RGB order, raw 0-255. */
function toCHW(rgba, size, bgr) {
  const n = size * size, out = numbers('people', 3 * n);
  const o0 = bgr ? 2 : 0, o2 = bgr ? 0 : 2;
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    out[i] = rgba[p + o0]; out[n + i] = rgba[p + 1]; out[2 * n + i] = rgba[p + o2];
  }
  return out;
}

// ---------- faces: SCRFD ----------
function iou(a, b) { // boxes as [x, y, w, h]
  const iw = Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]));
  const ih = Math.max(0, Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]));
  const inter = iw * ih;
  return inter / (a[2] * a[3] + b[2] * b[3] - inter);
}

function nms(dets, thr) {
  dets.sort((a, b) => b.score - a.score);
  const keep = [];
  for (const d of dets) if (keep.every((k) => iou(k.box, d.box) <= thr)) keep.push(d);
  return keep;
}

const prof = {};
function tick(k, t0) { prof[k] = (prof[k] || 0) + (now() - t0); return now(); }

/* SCRFD replaced YuNet (12 Dec): its landmarks align turned and small faces much better, which is
 * what the fingerprint model needs. Same ResNet-50 fingerprints, hand-checked test photos:
 * same-person pairs accepted at 1 false match in 1000: 97% -> 99.9% (normal), 87% -> 93% (night out);
 * people shown twice on the night-out set 2 -> 0; and it finds faces YuNet missed. */
function faceInput(work, w, h, raw = !!chip) { // raw: the graphics chip takes the bytes as they are
  const { data } = letterbox(work, w, h, FACE_IN, '#000');
  if (raw) return data;
  const n = FACE_IN * FACE_IN, input = numbers('faces', 3 * n);
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    input[i] = (data[p] - 127.5) / 128; input[n + i] = (data[p + 1] - 127.5) / 128; input[2 * n + i] = (data[p + 2] - 127.5) / 128;
  }
  return input;
}
async function detectFaces(work, w, h, input = faceInput(work, w, h)) {
  if (chip) return readFaces(eachRow((await chip.run([{ net: 'faces', input }]))[0], 15, true), w, h);
  let p0 = now();
  // The model is rewired to return one [rows, 15] tensor (one GPU read instead of nine).
  // Each row: score, box distances l t r b (in strides), 5 landmarks (x, y in strides); two anchors per cell;
  // rows go stride 8 cells, then 16, then 32.
  const out = await sessions.det.run({ 'input.1': new ort.Tensor('float32', input, [1, 3, FACE_IN, FACE_IN]) });
  p0 = tick('detRun', p0);
  return readFaces(eachRow(out.dets.data, 15), w, h);
}
/** An answer row by row: [row number, where it starts]. The graphics chip only sends the rows worth a look, each with its
 *  number in front. */
function* eachRow(o, cols, numbered) {
  if (numbered) for (let q = 0; q < o.length; q += cols + 1) yield [o, o[q], q + 1];
  else for (let i = 0, q = 0; q < o.length; i++, q += cols) yield [o, i, q];
}
function readFaces(rows, w, h) {
  const r = FACE_IN / Math.max(w, h), dets = [];
  for (const [o, row, q] of rows) {
    const score = o[q];
    if (score < FACE_MIN_SCORE) continue;
    let i = row, s = 8;
    while (i >= (FACE_IN / s) ** 2 * 2) { i -= (FACE_IN / s) ** 2 * 2; s *= 2; }
    const g = FACE_IN / s, cell = i >> 1, cx = (cell % g) * s, cy = Math.floor(cell / g) * s;
    const x1 = cx - o[q + 1] * s, y1 = cy - o[q + 2] * s, x2 = cx + o[q + 3] * s, y2 = cy + o[q + 4] * s;
    const pts = [];
    for (let k = 0; k < 5; k++) pts.push([(cx + o[q + 5 + 2 * k] * s) / r, (cy + o[q + 6 + 2 * k] * s) / r]);
    dets.push({ score, box: [x1 / r, y1 / r, (x2 - x1) / r, (y2 - y1) / r], pts });
  }
  return nms(dets, 0.4).filter((d) => d.box[2] >= FACE_MIN_PX);
}

/** Least-squares similarity transform mapping src points onto dst points. */
function similarity(src, dst) {
  const n = src.length;
  let msx = 0, msy = 0, mdx = 0, mdy = 0;
  for (let i = 0; i < n; i++) { msx += src[i][0]; msy += src[i][1]; mdx += dst[i][0]; mdy += dst[i][1]; }
  msx /= n; msy /= n; mdx /= n; mdy /= n;
  let num1 = 0, num2 = 0, den = 0;
  for (let i = 0; i < n; i++) {
    const px = src[i][0] - msx, py = src[i][1] - msy, qx = dst[i][0] - mdx, qy = dst[i][1] - mdy;
    num1 += px * qx + py * qy; num2 += px * qy - py * qx; den += px * px + py * py;
  }
  const a = num1 / den, b = num2 / den;
  return { a, b, tx: mdx - (a * msx - b * msy), ty: mdy - (b * msx + a * msy) };
}

/* A crowd goes through in portions. Safari takes the graphics away for good when a piece of work is not done after 3 s
 * (WebKit's Queue.mm; reported in https://github.com/microsoft/onnxruntime/issues/33753), and thirty faces at once can take
 * a slower iPhone that long. On the processor it keeps the memory down: a scanner takes 126 MB with 8 at a time, 88 with 4 and 73 with 2,
 * as much as the models need anyway. It is as fast, and the numbers are the same to the last digit. */
const AT_ONCE = 2;
const portions = async (one, work, list) => {
  const out = [];
  for (let i = 0; i < list.length; i += AT_ONCE) out.push(...await one(work, list.slice(i, i + AT_ONCE)));
  return out;
};

const alignCanvas = canvas(112, 112);
const alignCtx = alignCanvas.getContext('2d', { willReadFrequently: true });

/** A face cut out and turned upright, eyes and mouth where the face model expects them. */
function faceCrop(work, f) {
  const m = similarity(f.pts, REF);
  alignCtx.setTransform(1, 0, 0, 1, 0, 0);
  alignCtx.fillStyle = '#000'; alignCtx.fillRect(0, 0, 112, 112);
  alignCtx.setTransform(m.a, m.b, -m.b, m.a, m.tx, m.ty);
  alignCtx.drawImage(work, 0, 0);
  return alignCtx.getImageData(0, 0, 112, 112).data;
}

/** The faces of a photo in one batch: align each to 112x112, one model run.
 *  Returns { desc, q }: q is the fingerprint's length before normalising. Dark, blurry or tiny faces
 *  come out short (test photos: below 17 they rarely match anyone), so grouping trusts them less. */
async function faceFingerprints(work, faces) {
  if (!faces.length) return [];
  if (chip) return (await chipPrints(work, faces, [])).faces;
  if (faces.length > AT_ONCE) return portions(faceFingerprints, work, faces);
  const plane = 112 * 112, n = faces.length;
  const input = numbers('prints', n * 3 * plane, AT_ONCE * 3 * plane);
  faces.forEach((f, k) => {
    const px = faceCrop(work, f), off = k * 3 * plane;
    for (let i = 0, p = 0; i < plane; i++, p += 4) {
      input[off + i] = (px[p] - 127.5) / 127.5;
      input[off + plane + i] = (px[p + 1] - 127.5) / 127.5;
      input[off + 2 * plane + i] = (px[p + 2] - 127.5) / 127.5;
    }
  });
  spy('faces: found'); const p0 = now();
  const out = await sessions.face.run({ 'input.1': new ort.Tensor('float32', input, [n, 3, 112, 112]) });
  tick('faceRun', p0);
  const e = out[Object.keys(out)[0]].data;
  return Array.from({ length: n }, (_, k) => facePrint(e.subarray(k * 512, (k + 1) * 512)));
}
function facePrint(v) {
  let s = 0;
  for (let i = 0; i < v.length; i++) s += v[i] * v[i];
  return { desc: normalize(v), q: Math.sqrt(s) };
}

function normalize(v) {
  let s = 0;
  for (let i = 0; i < v.length; i++) s += v[i] * v[i];
  s = Math.sqrt(s) || 1;
  const o = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) o[i] = v[i] / s;
  return o;
}

// ---------- people: YOLOX ----------
let yoloGrid = null;
function grid() {
  if (yoloGrid) return yoloGrid;
  const g = [];
  for (const s of [8, 16, 32]) {
    const n = PERSON_IN / s;
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) g.push([x, y, s]);
  }
  return (yoloGrid = g);
}

function personInput(work, w, h, raw = !!chip) {
  const { data } = letterbox(work, w, h, PERSON_IN, '#727272');
  return raw ? data : toCHW(data, PERSON_IN, true);
}
async function detectPeople(work, w, h, input = personInput(work, w, h)) {
  let p0 = now();
  const tensor = new ort.Tensor('float32', input, [1, 3, PERSON_IN, PERSON_IN]);
  const out = await sessions.yolox.run({ images: tensor });
  p0 = tick('yoloxRun', p0);
  return readPeople(eachRow(out[Object.keys(out)[0]].data, 85), w, h);
}
function readPeople(rows, w, h) {
  const r = PERSON_IN / Math.max(w, h), g = grid(), dets = [];
  for (const [o, i, p] of rows) {
    const score = o[p + 4] * o[p + 5]; // objectness x "person"
    if (score < PERSON_MIN_SCORE) continue;
    const [gx, gy, s] = g[i];
    const cx = (o[p] + gx) * s, cy = (o[p + 1] + gy) * s, bw = Math.exp(o[p + 2]) * s, bh = Math.exp(o[p + 3]) * s;
    let x = (cx - bw / 2) / r, y = (cy - bh / 2) / r, x2 = (cx + bw / 2) / r, y2 = (cy + bh / 2) / r;
    x = Math.max(0, x); y = Math.max(0, y); x2 = Math.min(w, x2); y2 = Math.min(h, y2);
    dets.push({ score, box: [x, y, x2 - x, y2 - y] });
  }
  return nms(dets, 0.45).filter((d) => d.box[3] >= h * PERSON_MIN_HEIGHT && d.box[2] >= 12);
}

const bodyCanvas = canvas(128, 256);
const bodyCtx = bodyCanvas.getContext('2d', { willReadFrequently: true });

function bodyCrop(work, d) {
  bodyCtx.drawImage(work, d.box[0], d.box[1], d.box[2], d.box[3], 0, 0, 128, 256);
  return bodyCtx.getImageData(0, 0, 128, 256).data;
}
/** Colour cast of a crop (party lights): how far its average colour is from grey, 0 = neutral. */
function castOf(px) {
  let r = 0, g = 0, b = 0;
  for (let p = 0; p < px.length; p += 4) { r += px[p]; g += px[p + 1]; b += px[p + 2]; }
  const m = (r + g + b) / 3 + 1e-3;
  return Math.max(Math.abs(r / m - 1), Math.abs(g / m - 1), Math.abs(b / m - 1));
}

async function bodyFingerprints(work, people) {
  if (!people.length) return [];
  if (people.length > AT_ONCE) return portions(bodyFingerprints, work, people);
  const n = people.length, plane = 256 * 128;
  const input = numbers('outfits', n * 3 * plane, AT_ONCE * 3 * plane);
  const casts = [];
  people.forEach((d, k) => {
    const px = bodyCrop(work, d), off = k * 3 * plane;
    for (let i = 0, p = 0; i < plane; i++, p += 4) {
      input[off + i] = (px[p] / 255 - MEAN[0]) / STD[0];
      input[off + plane + i] = (px[p + 1] / 255 - MEAN[1]) / STD[1];
      input[off + 2 * plane + i] = (px[p + 2] / 255 - MEAN[2]) / STD[2];
    }
    casts.push(castOf(px));
  });
  const p0 = now();
  // OSNet-AIN x1.0 replaced OSNet x0.25 (12 Dec): one-evening test sets with faces hidden, the outfit
  // finds the right person 159 vs 130 times (of 454) at the same 7 wrong; night-out copies 106 vs 77.
  const out = await sessions.osnet.run({ crops: new ort.Tensor('float32', input, [n, 3, 256, 128]) });
  tick('osnetRun', p0);
  const e = out[Object.keys(out)[0]].data;
  const res = [];
  for (let k = 0; k < n; k++) res.push({ emb: normalize(e.subarray(k * 512, (k + 1) * 512)), cast: casts[k] });
  return res;
}

/** The fingerprints of a photo on the graphics chip, a few faces and bodies at a time. The next few are handed over while
 *  the chip still works on the ones before, so it never waits. */
async function chipPrints(work, faces, people) {
  const out = { faces: [], people: [] }, runs = [];
  const pack = (list, size, cut) => { const all = new Uint8Array(list.length * size); list.forEach((x, k) => all.set(cut(work, x), k * size)); return all; };
  for (let i = 0; i < Math.max(faces.length, people.length); i += together) {
    const f = faces.slice(i, i + together), p = people.slice(i, i + together), jobs = [], casts = [];
    if (f.length) jobs.push({ net: 'r50', input: pack(f, 112 * 112 * 4, faceCrop), n: f.length });
    if (p.length) jobs.push({ net: 'osnet_ain', input: pack(p, 256 * 128 * 4, (w, d) => { const px = bodyCrop(w, d); casts.push(castOf(px)); return px; }), n: p.length });
    if (runs.length > 1) await runs[runs.length - 2];
    runs.push(chip.run(jobs).then((r) => {
      f.forEach((_, k) => { out.faces[i + k] = facePrint(r[0].subarray(k * 512, (k + 1) * 512)); });
      p.forEach((_, k) => { out.people[i + k] = { emb: normalize(r[r.length - 1].subarray(k * 512, (k + 1) * 512)), cast: casts[k] }; });
    }));
    runs[runs.length - 1].catch(() => {}); // reported where it is awaited
  }
  await Promise.all(runs);
  return out;
}

// ---------- crops for the interface ----------
/** A small picture as a file. Where the browser cannot save a JPEG (seen in Safari on a virtual Mac: "The encoding operation
 *  failed") a plain bitmap does, which every browser can show: a missing preview must never stop a scan. */
let saveFails = 0; // in a row
async function toPicture(c, quality) {
  if (saveFails < 3) {
    try {
      const b = await c.convertToBlob({ type: 'image/jpeg', quality });
      if (b && b.size) { saveFails = 0; return b; }
    } catch (_) { /* below */ }
    saveFails++;
  }
  const w = c.width, h = c.height, px = c.getContext('2d').getImageData(0, 0, w, h).data, row = (w * 3 + 3) & ~3;
  const file = new ArrayBuffer(54 + row * h), head = new DataView(file), to = new Uint8Array(file, 54);
  head.setUint16(0, 0x424d); // "BM", then sizes, 1 plane, 24 bits, rows from the bottom up
  for (const [at, v] of [[2, file.byteLength], [10, 54], [14, 40], [18, w], [22, h], [26, 1 | 24 << 16], [34, row * h]]) head.setUint32(at, v, true);
  for (let y = 0; y < h; y++) {
    for (let x = 0, i = (h - 1 - y) * w * 4, o = y * row; x < w; x++, i += 4, o += 3) { to[o] = px[i + 2]; to[o + 1] = px[i + 1]; to[o + 2] = px[i]; }
  }
  return new Blob([file], { type: 'image/bmp' });
}

async function squareCrop(work, w, h, cx, cy, side, size = AVATAR) {
  side = Math.min(side, w, h);
  const x = Math.min(Math.max(0, cx - side / 2), w - side), y = Math.min(Math.max(0, cy - side / 2), h - side);
  const c = canvas(size, size);
  c.getContext('2d', { willReadFrequently: true }).drawImage(work, x, y, side, side, 0, 0, size, size); // not on the graphics chip: it would only go there and straight back
  const b = await toPicture(c, 0.82);
  letGo(c);
  return b;
}

// ---------- one photo ----------
/** Safari sets up a scanner's link to the graphics process at the first picture it opens, and on iOS 16 and 17 that can block the scanner
 *  for many seconds. So it opens a tiny one at once, while the models are still coming, and not the first photo.
 *  Chrome before 97 always draws on the graphics chip, and every scanner has to get hold of that first: 5 s on a simulated Android 12, one
 *  scanner after the other. A drawing as big as a photo gets it done now (small ones stay in plain memory). */
const spy = (s) => postMessage({ type: 'spy', s, at: Date.now() });
async function firstPicture() {
  spy('first: go');
  if (!OWN_CANVAS) return;
  const t = now();
  try {
    if (!SAFARI) {
      const c = canvas(1, 1), ctx = c.getContext('2d', { willReadFrequently: true }), says = ctx.getContextAttributes ? ctx.getContextAttributes() : {};
      if ('willReadFrequently' in says) return; // it draws in plain memory when asked
      c.width = WORK_MAX; c.height = 960;
      ctx.fillStyle = '#c86'; ctx.fillRect(0, 0, 32, 32); ctx.getImageData(0, 0, 1, 1);
      c.width = c.height = 1;
      prof.firstPicture = Math.round(now() - t);
      return;
    }
    const c = canvas(32, 32), ctx = c.getContext('2d', { willReadFrequently: readFast });
    ctx.fillStyle = '#c86'; ctx.fillRect(0, 0, 32, 32); spy('first: drawn');
    const saved = await c.convertToBlob({ type: 'image/jpeg' }); spy('first: saved');
    const bmp = await createImageBitmap(saved, { imageOrientation: 'from-image', resizeWidth: 16, resizeQuality: 'medium' });
    spy('first: opened'); ctx.drawImage(bmp, 0, 0); ctx.getImageData(0, 0, 1, 1); bmp.close(); spy('first: done');
  } catch (_) { /* then the first photo does it, as before */ }
  prof.firstPicture = Math.round(now() - t);
}
/** Scanners side by side open one photo at a time: a 48 megapixel one takes 190 MB while it is open. */
let sideBySide = false;
async function decode(file) {
  spy('decode: go'); const t = now(), size = await photoSize(file).catch(() => null); spy('decode: size known');
  if (size && size.jpeg) {
    const frame = await openReduced(file, size).catch(() => null);
    if (frame) return workingCopy(frame, t);
  }
  let mine = false;
  if (sideBySide && navigator.locks) {
    /* On iOS 16 and 17 the first photo that a scanner opens can take up to a minute, and all the others stood behind it. (That scanner cannot
     * step aside itself, it is blocked.) So in Safari nobody waits longer than 3 s, and only once: there an open photo is small. */
    const over = new AbortController(), timer = SAFARI && setTimeout(() => { sideBySide = false; over.abort(); }, 3000);
    try { return await navigator.locks.request('ab3ath-open', { signal: over.signal }, () => { clearTimeout(timer); mine = true; return openOne(file, size); }); }
    catch (e) { if (mine) throw e; } // no locks on this page, or waited long enough: go ahead without
    finally { clearTimeout(timer); }
  }
  return openOne(file, size);
}
const SAFARI = /AppleWebKit/.test(navigator.userAgent) && !/Chrome\//.test(navigator.userAgent); // and every browser on an iPhone
async function openOne(file, size) {
  spy('open: go'); const t = now(), how = {};
  /* Safari unpacks a photo above 5 megapixels at a half, a quarter or an eighth of its size, but only when it is asked for a small
   * picture straight away (WebKit's BitmapImageDescriptor.cpp). A 24 megapixel photo then takes 6 MB of memory instead of 98. */
  const long = size ? Math.max(size.w, size.h) : 0;
  if (SAFARI && long > WORK_MAX) Object.assign(how, { resizeWidth: Math.round(size.w * WORK_MAX / long), resizeQuality: 'medium' }); // it works out the height itself; 'low', the usual one, leaves jagged edges
  // respect the photo's EXIF rotation, or portrait shots are analysed sideways (faces lying down)
  let bmp;
  try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image', ...how }); }
  catch (_) { bmp = await createImageBitmap(file, how).catch(() => createImageBitmap(file)); } // older browsers turn it without being told, and do not know the word
  spy('open: done'); const made = workingCopy(bmp, t); spy('copy: done'); return made;
}
function workingCopy(bmp, t) {
  const w0 = bmp.displayWidth || bmp.width, h0 = bmp.displayHeight || bmp.height;
  const long = Math.max(w0, h0), s = long > WORK_MAX + 1 ? WORK_MAX / long : 1; // + 1: browsers round up
  const w = Math.round(w0 * s), h = Math.round(h0 * s);
  const work = canvas(w, h);
  const ctx = work.getContext('2d', { willReadFrequently: readFast });
  ctx.imageSmoothingQuality = 'medium'; // 'low', the usual one, leaves jagged edges when a photo becomes three times smaller
  ctx.drawImage(bmp, 0, 0, w, h);
  bmp.close();
  return { work, w, h, ms: now() - t };
}

/* Chrome can unpack a big JPEG at 1/8, 2/8 or 3/8 of its size: up to three times faster, and a 200 megapixel photo takes 12 MB
 * of memory instead of 800. Browsers that do not know how a frame is turned are left out: a photo could come out sideways. */
const REDUCES = typeof ImageDecoder === 'function' && typeof VideoFrame === 'function' && 'rotation' in VideoFrame.prototype;
async function openReduced(file, size) {
  const eighths = Math.ceil(8 * WORK_MAX / Math.max(size.w, size.h));
  if (!REDUCES || eighths > 3) return null;
  const [w, h] = size.turned ? [size.h, size.w] : [size.w, size.h]; // as stored
  const d = new ImageDecoder({ data: file.stream(), type: 'image/jpeg', desiredWidth: Math.ceil(w * eighths / 8), desiredHeight: Math.ceil(h * eighths / 8) });
  try {
    const { image } = await d.decode();
    if (image.displayWidth > image.displayHeight === size.w > size.h) return image;
    image.close(); return null; // not turned upright: open it the usual way
  } finally { d.close(); }
}
/** How many pixels a photo has once it is upright, from its first bytes. null: another kind of picture, or an odd one. */
async function photoSize(file) {
  const d = new DataView(await file.slice(0, 1 << 17).arrayBuffer());
  if (d.byteLength < 12) return null;
  if (d.getUint16(0) === 0xffd8) return jpegSize(file, d);
  if (d.getUint32(4) !== 0x66747970) return null; // "ftyp": an iPhone's own format
  if (!self.heicInfo) importScripts('heic.js' + self.location.search);
  return heicInfo(file);
}
async function jpegSize(file, d) {
  let from = 0, turned = false;
  for (let p = 2, parts = 0; parts < 300; parts++) {
    if (p + 10 > from + d.byteLength) { // some cameras put megabytes of notes before the picture
      from = p; d = new DataView(await file.slice(p, p + (1 << 16)).arrayBuffer());
      if (d.byteLength < 10) return null;
    }
    const q = p - from, kind = d.getUint8(q + 1);
    if (d.getUint8(q) !== 0xff) return null;
    if (kind === 0xe1) turned = turned || exifTurned(d, q + 4);
    if (kind >= 0xc0 && kind <= 0xcf && kind !== 0xc4 && kind !== 0xc8 && kind !== 0xcc) {
      const h = d.getUint16(q + 5), w = d.getUint16(q + 7);
      return w && h ? { w: turned ? h : w, h: turned ? w : h, turned, jpeg: true } : null;
    }
    p += 2 + d.getUint16(q + 2);
  }
  return null;
}
/** Does the camera's note (EXIF) at this place say that the photo lies on its side? */
function exifTurned(d, at) {
  try {
    if (d.getUint32(at) !== 0x45786966) return false; // "Exif"
    const t = at + 6, little = d.getUint16(t) === 0x4949, list = t + d.getUint32(t + 4, little);
    for (let i = 0, n = d.getUint16(list, little); i < n; i++) if (d.getUint16(list + 2 + 12 * i, little) === 0x112) return d.getUint16(list + 10 + 12 * i, little) >= 5;
  } catch (_) { /* cut short or damaged: treat it as upright */ }
  return false;
}

/* ---------- GPU mode: photos are opened next door ----------
 * Opening a photo blocks the worker that does it (about 100 ms for 24 megapixels), and the graphics chip would sit
 * waiting for its next job. So in GPU mode two small workers open the photos and prepare the two pictures the finders
 * look at. If they cannot be started, everything happens here as before. */
let helpers = null, nextHelper = 0, nextAsk = 1;
const asked = new Map();
function startHelpers(n) {
  try {
    helpers = Array.from({ length: n }, () => {
      const w = new Worker(self.location.href);
      w.onmessage = (e) => { const a = asked.get(e.data.id); asked.delete(e.data.id); if (a) { if (e.data.error) a.rej(new Error(e.data.error)); else a.res(e.data.dec); } };
      w.onerror = (e) => { if (e.preventDefault) e.preventDefault(); stopHelpers(); };
      return w;
    });
  } catch (_) { stopHelpers(); }
}
function stopHelpers() {
  for (const w of helpers || []) w.terminate();
  helpers = null;
  for (const a of asked.values()) a.rej(null); // null: not the photo's fault, open it here
  asked.clear();
}
function openPhoto(file) {
  if (!helpers) return decode(file);
  return new Promise((res, rej) => {
    const id = nextAsk++;
    asked.set(id, { res, rej });
    helpers[nextHelper++ % helpers.length].postMessage({ type: 'open', id, file, raw: !!chip });
  }).catch((e) => { if (e) throw e; return decode(file); });
}
/** the helper's side */
async function openForOther(m) {
  givesAway = true;
  try {
    const dec = await decode(m.file);
    dec.sig = signature(dec.work, dec.w, dec.h);
    dec.faceIn = faceInput(dec.work, dec.w, dec.h, m.raw);
    dec.personIn = personInput(dec.work, dec.w, dec.h, m.raw);
    dec.work = dec.work.transferToImageBitmap();
    postMessage({ id: m.id, dec }, [dec.work, dec.sig.buffer, dec.faceIn.buffer, dec.personIn.buffer]);
  } catch (e) { postMessage({ id: m.id, error: String(e && e.message || e) || 'This photo cannot be opened' }); }
}

/* ---------- burst shots ----------
 * People take 3-5 shots of the same pose. A tiny greyscale thumbnail tells us when a photo is
 * nearly identical to the previous one; then the previous photo's people are reused (fresh crops
 * and thumbnail from this photo) instead of running all four models again. */
const SIG_W = 32, SIG_H = 24;
const BURST_MAX_DIFF = 3.5; // mean absolute grey difference (0-255) below which two photos count as the same shot
const sigCanvas = canvas(SIG_W, SIG_H);
const sigCtx = sigCanvas.getContext('2d', { willReadFrequently: true });
function signature(work, w, h) {
  sigCtx.drawImage(work, 0, 0, w, h, 0, 0, SIG_W, SIG_H);
  const px = sigCtx.getImageData(0, 0, SIG_W, SIG_H).data;
  const g = new Uint8Array(SIG_W * SIG_H);
  for (let i = 0, p = 0; i < g.length; i++, p += 4) g[i] = (px[p] * 77 + px[p + 1] * 150 + px[p + 2] * 29) >> 8;
  return g;
}
function sigDiff(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]);
  return s / a.length;
}
let prevShot = null; // { sig, w, h, shot }. shot: the people of that photo, with copies of the fingerprints, once it is finished

/** First half of a photo: who is where. */
async function look(dec) {
  const { work, w, h } = dec, sig = dec.sig || signature(work, w, h);
  const same = !!prevShot && prevShot.w === w && prevShot.h === h && sigDiff(sig, prevShot.sig) < BURST_MAX_DIFF;
  const x = { dec, same, shot: same ? prevShot.shot : {}, t: { decode: dec.ms } };
  prevShot = { sig, w, h, shot: x.shot };
  if (!same) await find(x);
  return x;
}
async function find(x) {
  const { t, dec: { work, w, h, faceIn, personIn } } = x;
  let t0 = now();
  if (chip) { // both in one go
    const [f, p] = await chip.run([{ net: 'faces', input: faceIn || faceInput(work, w, h) }, { net: 'people', input: personIn || personInput(work, w, h) }]);
    x.faces = readFaces(eachRow(f, 15, true), w, h);
    x.people = readPeople(eachRow(p, 6, true), w, h);
    t.faceDetect = now() - t0;
    return;
  }
  x.faces = await detectFaces(work, w, h, faceIn);
  t.faceDetect = now() - t0;
  t0 = now();
  x.people = await detectPeople(work, w, h, personIn);
  t.personDetect = now() - t0;
}

/** Second half: the fingerprints, and the small pictures for the screen. */
async function finish(x) {
  const { t, shot, dec: { work, w, h } } = x;
  if (x.same && shot.faces) {
    t.burst = 1;
    return build(work, w, h, shot.faces.map((f) => ({ ...f, desc: Float32Array.from(f.desc) })), shot.people.map((p) => ({ ...p, emb: Float32Array.from(p.emb) })), t);
  }
  if (x.same) await find(x); // the photo it looks like went wrong
  const { faces, people } = x;
  let t0 = now(), prints;
  if (chip) {
    prints = await chipPrints(work, faces, people);
    t.faceEmbed = now() - t0;
  } else {
    prints = { faces: await faceFingerprints(work, faces) };
    t.faceEmbed = now() - t0;
    t0 = now();
    prints.people = await bodyFingerprints(work, people);
    t.bodyEmbed = now() - t0;
  }
  faces.forEach((f, i) => { f.desc = prints.faces[i].desc; f.q = prints.faces[i].q; });
  people.forEach((p, i) => { p.emb = prints.people[i].emb; p.cast = prints.people[i].cast; });
  // keep copies: the originals are handed (transferred) to the page and become unusable here
  shot.faces = faces.map((f) => ({ score: f.score, box: f.box, pts: f.pts, q: f.q, desc: Float32Array.from(f.desc) }));
  shot.people = people.map((p) => ({ score: p.score, box: p.box, cast: p.cast, emb: Float32Array.from(p.emb) }));
  return build(work, w, h, faces, people, t);
}

async function build(work, w, h, faces, people, t) {
  let t0;
  // Pair each face with the body it sits on. In a crowd a face can fall inside several boxes, and a wrong
  // pair gives that person someone else's outfit, so every face-body pair is scored on how well the face
  // fits the box's head position (centred, near the top, a plausible size) and the best pairs win first.
  // Test sets, outfit-only matching: right +13, wrong -4; suite score 446 -> 436.
  const pairs = [];
  faces.forEach((f, fi) => {
    const fx = f.box[0] + f.box[2] / 2, fy = f.box[1] + f.box[3] / 2;
    people.forEach((p, bi) => {
      const [x, y, bw, bh] = p.box;
      if (fx < x - bw * 0.05 || fx > x + bw * 1.05 || fy < y - f.box[3] * 0.5 || fy > y + bh * 0.5 || f.box[2] > bw * 0.95) return;
      const dx = Math.abs(fx - (x + bw / 2)) / bw;
      const dy = Math.max(0, (fy - y) / bh - 0.12);
      const r = f.box[2] / bw;
      pairs.push([2.5 * dx + 2.0 * dy + 0.6 * Math.abs(Math.log(Math.max(r, 0.05) / 0.3)), fi, bi]);
    });
  });
  pairs.sort((a, b) => a[0] - b[0]);
  const used = new Set(), linked = new Set();
  for (const [, fi, bi] of pairs) {
    if (linked.has(fi) || used.has(bi)) continue;
    linked.add(fi); used.add(bi); faces[fi].body = bi;
  }

  t0 = now();
  const instances = [];
  for (const f of faces) {
    const p = f.body != null ? people[f.body] : null;
    instances.push({
      face: { desc: f.desc, box: f.box, score: f.score, q: f.q },
      body: p ? { emb: p.emb, box: p.box, cast: p.cast } : null,
      avatar: await squareCrop(work, w, h, f.box[0] + f.box[2] / 2, f.box[1] + f.box[3] / 2, f.box[2] * 1.7),
    });
  }
  for (let i = 0; i < people.length; i++) {
    if (used.has(i)) continue;
    const p = people[i];
    instances.push({
      face: null,
      body: { emb: p.emb, box: p.box, cast: p.cast },
      avatar: await squareCrop(work, w, h, p.box[0] + p.box[2] / 2, p.box[1] + Math.min(p.box[2], p.box[3]) * 0.55, Math.min(p.box[2], p.box[3]) * 1.05),
    });
  }
  const tc = canvas(Math.round(w * Math.min(1, THUMB_MAX / Math.max(w, h))), Math.round(h * Math.min(1, THUMB_MAX / Math.max(w, h))));
  tc.getContext('2d', { willReadFrequently: true }).drawImage(work, 0, 0, tc.width, tc.height);
  const thumb = await toPicture(tc, 0.78);
  letGo(tc);
  t.crops = now() - t0; spy('photo done');
  return { w, h, thumb, instances, timing: t };
}

const words = (e) => String((e && e.message) || e);
/** The first half of a photo. Never fails: what went wrong is told to the page in the photo's turn. */
async function begin(m, opening) {
  if (m.job <= cancelledUpTo) { if (opening) opening.catch(() => {}); return { m, stop: {} }; }
  let dec;
  try { dec = await (opening || openPhoto(m.file)); } catch (e) { return { m, stop: { decodeError: true, error: words(e) } }; }
  try { return { m, x: await look(dec) }; } catch (e) { return { m, stop: { error: words(e) } }; }
}
async function end({ m: { job, key }, x, stop }) {
  if (stop) { postMessage({ type: 'photo', job, key, ...stop }); return; }
  try {
    const result = await finish(x);
    letGo(x.dec.work);
    const transfer = [];
    for (const inst of result.instances) {
      if (inst.face) transfer.push(inst.face.desc.buffer);
      if (inst.body) transfer.push(inst.body.emb.buffer);
    }
    postMessage({ type: 'photo', job, key, result }, transfer);
  } catch (e) { // the page replaces this scanner and tries the photo again
    postMessage({ type: 'photo', job, key, error: words(e) });
  }
}

/** Fingerprint of the main face in a saved avatar: lets saved names re-learn a new face model. */
async function embedAvatar(id, blob) {
  try {
    const dec = await decode(blob);
    const faces = (await detectFaces(dec.work, dec.w, dec.h)).sort((a, b) => b.box[2] - a.box[2]).slice(0, 1);
    const fp = await faceFingerprints(dec.work, faces);
    postMessage({ type: 'avatar', id, model: FACE_MODEL, desc: fp.length ? fp[0].desc : null, q: fp.length ? fp[0].q : 0 });
  } catch (err) {
    postMessage({ type: 'avatar', id, model: FACE_MODEL, desc: null, error: String(err && err.message || err) });
  }
}

/* One photo at a time. On the graphics chip the second half of a photo overlaps with the first half of the next one: while
 * the people of one are cut out and saved, the chip already looks for those of the other. */
let queue = Promise.resolve(), ends = Promise.resolve();
const enqueue = (fn) => { queue = queue.then(fn, fn); return queue; };

self.onmessage = (e) => {
  const m = e.data;
  const failed = (err) => postMessage({ type: 'error', message: String(err && err.message || err) });
  if (m.type === 'open') { openForOther(m); return; }
  if (m.type === 'prof') { postMessage({ type: 'prof', prof }); return; }
  if (m.type === 'init') enqueue(() => init({ opts: {}, ...m }).catch(failed));
  else if (m.type === 'photo') {
    const opening = helpers && m.job > cancelledUpTo ? openPhoto(m.file) : null; // opens while the photos before it are read
    if (opening) opening.catch(() => {}); // reported where it is awaited
    if (chip) { const first = enqueue(() => begin(m, opening)); ends = ends.then(async () => end(await first)); } else enqueue(async () => end(await begin(m, opening)));
  } else if (m.type === 'avatar') enqueue(() => embedAvatar(m.id, m.blob));
  else if (m.type === 'cancel') cancelledUpTo = Math.max(cancelledUpTo, m.job || 0);
};
