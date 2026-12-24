import { groupPeople, PROFILES } from './engine/group.js';

/* ============================================================
   ab3ath: pick photos, find who is in them, send each friend theirs.
   Everything runs on the phone. The heavy lifting is in engine/worker.js.
   ============================================================ */

const BUILD = '58';
const $ = (id) => document.getElementById(id);
const reduceMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const local = {
  get(k, d) { try { const v = localStorage.getItem('ab3ath:' + k); return v == null ? d : JSON.parse(v); } catch (_) { return d; } },
  set(k, v) { try { localStorage.setItem('ab3ath:' + k, JSON.stringify(v)); } catch (_) { /* private mode */ } },
  del(k) { try { localStorage.removeItem('ab3ath:' + k); } catch (_) { /* private mode */ } },
};

// Strictness moves the face bar of whichever face model this phone uses (engine/group.js PROFILES).
const STRICT = [
  { label: 'Groups a lot', dT: -0.06, bodyT: 0.70, margin: 0.03 },
  { label: 'Groups more', dT: -0.03, bodyT: 0.74, margin: 0.04 },
  { label: 'Balanced', dT: 0 },
  { label: 'Careful', dT: 0.04, bodyT: 0.82, margin: 0.07 },
  { label: 'Very careful', dT: 0.08, bodyT: 0.86, margin: 0.09 },
];
const prof = () => PROFILES[S.faceModel] || PROFILES.r50;
function groupOpts() {
  const { label, dT, ...rest } = STRICT[S.settings.strict] || STRICT[2];
  const p = prof();
  return { ...p, ...rest, faceT: p.faceT + dT, faceWeak: p.faceT + dT - 0.08 };
}

const S = {
  screen: 'home',
  engine: { state: 'loading', worker: null, ready: null, stats: null, pct: 0, error: null },
  photos: [],            // { id, shareFile, thumbUrl, count, error }
  instances: [],         // { id, photoId, face, body, avatarUrl, size }
  groups: [],
  byInstance: new Map(), // instance id -> group
  people: [],            // saved: { id, name, faces: { r50: [...], mbf: [...] }, avatar, url, createdAt }; descs = this phone's model
  faceModel: local.get('faceModel', null), // which face model this phone's scanner uses (set when it is ready)
  names: new Map(),      // instance id -> name for this batch (people with no clear face)
  merges: [],            // [instanceId, instanceId] the user said are one person
  hidden: new Set(),     // instance ids of people the user hid
  excluded: new Map(),   // anchor instance id -> Set(photo ids) left out
  sent: new Map(),       // anchor instance id -> number of photos shared
  // v2: photos with nobody in them (decor, food, the venue) go to everyone by default, also for phones that
  // had the old "off" saved without ever choosing it
  settings: (({ v, ...saved }) => ({ batch: 0, strict: 2, ...saved, noFace: v >= 2 ? saved.noFace !== false : true, v: 2 }))(local.get('settings', {})),
  scan: { job: 0, running: false, total: 0, done: 0, t0: 0, stage: {} },
  live: [],              // quick face-only grouping shown while scanning
  log: [],
  nextPhoto: 1,
  nextInst: 1,
};

function logEvent(msg) {
  S.log.push(`${new Date().toLocaleTimeString()}  ${msg}`);
  if (S.log.length > 80) S.log.shift();
}

function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'i');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', '#i-' + name);
  svg.append(use);
  return svg;
}
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/* ---------------- saved people (IndexedDB) ---------------- */
const db = (() => {
  let p = null;
  let memory = null; // where the browser refuses to store anything, names still work until the page is closed
  const open = () => p || (p = new Promise((res, rej) => {
    const r = indexedDB.open('ab3ath-v2', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('people', { keyPath: 'id', autoIncrement: true });
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  }));
  const tx = async (mode, fn) => {
    const d = await open();
    return new Promise((res, rej) => {
      const t = d.transaction('people', mode);
      const req = fn(t.objectStore('people'));
      t.oncomplete = () => res(req && req.result);
      t.onerror = t.onabort = () => rej(t.error || new Error('storage refused'));
    });
  };
  // avatars are stored as plain bytes: private tabs on iPhones cannot store a Blob
  const pack = async (v) => (v.avatar instanceof Blob ? { ...v, avatar: { type: v.avatar.type, bytes: await new Response(v.avatar).arrayBuffer() } } : v);
  const unpack = (v) => (v.avatar && v.avatar.bytes ? { ...v, avatar: new Blob([v.avatar.bytes], { type: v.avatar.type }) } : v);
  const all = async () => (memory ? [...memory.values()] : ((await tx('readonly', (s) => s.getAll())) || []).map(unpack));
  return {
    all,
    put: async (v) => {
      if (!memory) {
        try { const rec = await pack(v); return await tx('readwrite', (s) => s.put(rec)); } catch (e) {
          logEvent('This browser does not store names: ' + (e && e.message));
          memory = new Map((await all().catch(() => [])).map((x) => [x.id, x]));
        }
      }
      if (v.id == null) v.id = Date.now();
      memory.set(v.id, v);
      return v.id;
    },
    del: async (id) => (memory ? void memory.delete(id) : tx('readwrite', (s) => s.delete(id))),
  };
})();

async function loadPeople() {
  for (const p of S.people) if (p.url) URL.revokeObjectURL(p.url);
  try { S.people = (await db.all()) || []; } catch (e) { S.people = []; logEvent('Could not read saved people: ' + (e && e.message)); }
  for (const p of S.people) {
    p.url = p.avatar ? URL.createObjectURL(p.avatar) : '';
    // fingerprints only compare within one model; older saves (SFace, 128 numbers) are left out
    p.descs = (p.faces && p.faces[S.faceModel]) || [];
    if (p.descs.length >= 3) p.descs = coreFaces(p.descs.map((d) => ({ face: { desc: d } }))).map((m) => m.face.desc);
  }
  try { indexedDB.deleteDatabase('ab3ath'); } catch (_) { /* old test build data */ }
}

/* Saved names hold fingerprints of one face model. When this phone's model has none yet (first
 * update from the old engine, or the phone moved from GPU to CPU scanning), the scanner reads the
 * face in the saved avatar, so the name keeps working with no action from the user. Each new
 * naming then adds real samples from the photos. */
const relearning = new Set();
function relearnPeople() {
  if (S.engine.state !== 'ready') return;
  for (const p of S.people) {
    if (p.descs.length || !p.avatar || relearning.has(p.id)) continue;
    relearning.add(p.id);
    S.engine.worker.postMessage({ type: 'avatar', id: p.id, blob: p.avatar });
  }
}
async function onAvatarFace(m) {
  relearning.delete(m.id);
  const p = S.people.find((x) => x.id === m.id);
  if (!p || !m.desc || m.model !== S.faceModel) { if (m.error || (p && !m.desc)) logEvent(`Could not re-learn ${p ? p.name : 'a saved person'}'s face`); return; }
  const { url, descs, ...rec } = p;
  rec.faces = { ...(p.faces || {}), [m.model]: [Float32Array.from(m.desc)] };
  delete rec.descs;
  try { await db.put(rec); } catch (_) { /* keep it in memory for now */ }
  p.faces = rec.faces; p.descs = rec.faces[m.model];
  logEvent(`Re-learned ${p.name}'s face (${m.model})`);
  if (S.instances.length) { regroup(); if (S.screen === 'results') renderResults(false); }
}

/* ---------------- engine ----------------
 * Three ways to scan. The app picks the best one this phone can run, and moves down by itself when one fails:
 *   gpu   on the graphics chip, with the accurate face model
 *   cpu   on several processor cores, with the light face model
 *   safe  on one core, one photo at a time: the least memory
 * A step down is remembered until the browser is updated (or two weeks, if the phone closed the page over it). */
const WEBKIT = /Apple/.test(navigator.vendor || ''); // Safari, and every browser on an iPhone
const JSPI = typeof WebAssembly === 'object' && typeof WebAssembly.Suspending === 'function';
const STEP_DOWN = { gpu: 'cpu', cpu: 'safe' };
const TEST = new URLSearchParams(location.search); // for the device tests: ?mode=cpu, ?runtime=asyncify, ?face=r50

async function bestMode() {
  if (TEST.get('mode')) return TEST.get('mode');
  const saved = local.get('mode', null);
  if (saved && (saved.ua === navigator.userAgent || saved.until > Date.now())) return saved.mode;
  // Safari 26 has a GPU mode too, but not one the scanner survives there (see engine/worker.js)
  if (navigator.gpu && (JSPI || !WEBKIT)) {
    try {
      const adapter = await Promise.race([navigator.gpu.requestAdapter(), new Promise((r) => setTimeout(r, 3000))]);
      if (adapter) return 'gpu';
    } catch (_) { /* no usable GPU */ }
  }
  return 'cpu';
}
function stepDown(why, days = 0) {
  const from = S.engine.mode, to = STEP_DOWN[from];
  if (!to) return false;
  logEvent(`${why}. Switching from ${from} to ${to} mode`);
  S.engine.mode = to;
  local.set('mode', { mode: to, ua: navigator.userAgent, until: Date.now() + days * 864e5, why });
  return true;
}

/* Flight recorder. A phone that runs out of memory closes the page without a word, and Safari opens it again as if
 * nothing happened. So while the scanner works, a note in storage says what it was doing. A note still there at the
 * next start means the page died, and the app goes on in a simpler mode instead of dying again. */
const flight = {
  note: null,
  timer: 0,
  set(phase) { // 'start' the scanner, 'pick' photos, 'scan' them, and 'after': the seconds after the work, when Safari 26 used to die
    clearTimeout(this.timer);
    this.note = { phase, mode: S.engine.mode, ua: navigator.userAgent, away: document.hidden };
    local.set('flight', this.note);
    if (phase === 'after') this.timer = setTimeout(() => this.clear(), 20000);
  },
  away(yes) { if (this.note) { this.note.away = yes; local.set('flight', this.note); } },
  clear() { clearTimeout(this.timer); this.note = null; local.del('flight'); },
  /** what the page was doing if the phone closed it last time, else null */
  last() {
    const f = local.get('flight', null);
    local.del('flight');
    return f && !f.away && f.ua === navigator.userAgent ? f : null;
  },
};
// closed, reloaded or left by the person: not a crash
document.addEventListener('visibilitychange', () => flight.away(document.hidden));
window.addEventListener('pagehide', () => flight.away(true));
window.addEventListener('pageshow', () => flight.away(document.hidden));

function newReady() {
  S.engine.ready = new Promise((resolve, reject) => { S.engine._res = resolve; S.engine._rej = reject; });
  S.engine.ready.catch(() => {});
}
newReady();

function startEngine() {
  try { S.engine.worker && S.engine.worker.terminate(); } catch (_) { /* already gone */ }
  const w = new Worker('engine/worker.js?v=' + BUILD);
  S.engine.worker = w;
  // whoever is already waiting for the scanner keeps waiting while it moves to a simpler mode
  if (S.engine.state !== 'loading') newReady();
  S.engine.state = 'loading';
  S.engine.pct = 0;
  S.engine.step = '';
  S.engine.quiet = 0;
  w.onmessage = (e) => { if (S.engine.worker === w) onEngine(e.data); };
  w.onerror = (e) => { if (e.preventDefault) e.preventDefault(); if (S.engine.worker === w) engineFailed(e.message || 'The scanner stopped unexpectedly'); };
  if (!S.scan.running) flight.set('start');
  w.postMessage({ type: 'init', base: location.href, opts: { mode: S.engine.mode, webkit: WEBKIT, runtime: TEST.get('runtime'), faceModel: TEST.get('face') } });
  renderEngine();
}

function engineFailed(msg) {
  logEvent('Engine error: ' + msg);
  if (S.engine.state === 'ready') {
    if (S.scan.running) recoverScan(msg);
    else if ((S.engine.deaths = (S.engine.deaths || 0) + 1) < 4) startEngine(); // died while idle: have a fresh one waiting
    else engineError(msg);
    return;
  }
  const offline = /^download:/.test(msg);
  if (!offline && stepDown(msg)) { startEngine(); return; }
  engineError(msg, offline);
}
function engineError(msg, offline) {
  S.engine.state = 'error';
  S.engine.error = msg;
  S.engine.offline = !!offline;
  flight.clear();
  try { S.engine.worker && S.engine.worker.terminate(); } catch (_) { /* already gone */ }
  S.engine._rej(new Error(msg));
  renderEngine();
}
// the download failed: try again as soon as the phone is back online or the app is opened again
const retryEngine = () => { if (S.engine.state === 'error' && S.engine.offline && !document.hidden) startEngine(); };
window.addEventListener('online', retryEngine);
document.addEventListener('visibilitychange', retryEngine);

/* Nobody should sit in front of a scanner that stopped answering: seconds without a sign of life, counted only while
 * the page is on screen (a locked phone pauses everything, and that is fine). */
setInterval(() => {
  if (document.hidden || S.engine.state === 'error') return;
  S.engine.quiet = (S.engine.quiet || 0) + 1;
  if (S.engine.state === 'loading') {
    const working = /^(setup|warm-up)/.test(S.engine.step);
    if (S.engine.quiet < 60) return;
    if (working) engineFailed(`No answer for 60 s during ${S.engine.step}`);
    else { logEvent('The download stalled; trying again'); startEngine(); } // keeps what is already saved on the phone
  } else if (S.scan.running && S.scan.sent && S.engine.quiet >= (S.engine.mode === 'gpu' ? 40 : 90)) {
    recoverScan(`No answer for ${S.engine.quiet} s`);
  }
}, 1000);

function onEngine(m) {
  S.engine.quiet = 0;
  if (m.type === 'loading') {
    S.engine.pct = m.total ? Math.round((m.got / m.total) * 100) : 0;
    renderEngine();
  } else if (m.type === 'step') {
    S.engine.step = m.step;
  } else if (m.type === 'ready') {
    S.engine.state = 'ready';
    S.engine.stats = m.stats;
    logEvent(`Engine ready on ${m.stats.backend} (${m.stats.model}, ${m.stats.runtime}): download ${m.stats.downloadMs} ms, setup ${m.stats.createMs} ms, warm-up ${m.stats.warmupMs} ms`);
    if (m.stats.model !== S.faceModel) { S.faceModel = m.stats.model; local.set('faceModel', S.faceModel); loadPeople().then(relearnPeople); }
    else relearnPeople();
    if (!S.scan.running) flight.set('after');
    S.engine._res();
    renderEngine();
  } else if (m.type === 'error') {
    if (m.where === 'init') engineFailed(m.message);
    else { logEvent('Scan error: ' + m.message); if (S.scan.running) recoverScan(m.message); }
  } else if (m.type === 'decode' || m.type === 'encode') {
    pagePixels(m, S.engine.worker);
  } else if (m.type === 'avatar') {
    onAvatarFace(m);
  } else if (m.type === 'photo') {
    if (m.jobId === S.scan.job) onPhoto(m);
  } else if (m.type === 'done') {
    if (m.jobId === S.scan.job && S.scan.running && S.scan.done >= S.scan.total) finishScan();
  }
}

/** iPhones before iOS 16.4 can only open and save pictures on the page itself, so the scanner asks us to (engine/oldphone.js). */
async function pagePixels(m, worker) {
  const c = document.createElement('canvas'), ctx = c.getContext('2d');
  try {
    if (m.type === 'decode') {
      const img = new Image(), url = URL.createObjectURL(m.file);
      try {
        await new Promise((res, rej) => { img.onload = res; img.onerror = () => rej(new Error('This photo cannot be opened here')); img.src = url; });
        const k = Math.min(1, 1280 / Math.max(img.naturalWidth, img.naturalHeight));
        c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
        ctx.drawImage(img, 0, 0, c.width, c.height);
      } finally { URL.revokeObjectURL(url); }
      const data = ctx.getImageData(0, 0, c.width, c.height).data.buffer;
      worker.postMessage({ type: 'page', id: m.id, w: c.width, h: c.height, data }, [data]);
    } else {
      c.width = m.w; c.height = m.h;
      ctx.putImageData(new ImageData(new Uint8ClampedArray(m.data), m.w, m.h), 0, 0);
      const blob = await new Promise((res) => c.toBlob(res, m.mime, m.quality));
      worker.postMessage({ type: 'page', id: m.id, blob });
    }
  } catch (e) { worker.postMessage({ type: 'page', id: m.id, error: String((e && e.message) || e) }); }
  c.width = c.height = 0; // Safari keeps a canvas's memory until it is emptied
}

function renderEngine() {
  const line = $('engine-line'), text = $('engine-text');
  line.dataset.state = S.engine.state;
  const arc = line.querySelector('.arc');
  if (S.engine.state === 'loading') {
    arc.style.setProperty('--off', String(100 - Math.max(4, S.engine.pct * 0.9)));
    text.textContent = S.engine.pct < 100 ? `Getting ready  ${S.engine.pct}%` : 'Almost ready';
  } else if (S.engine.state === 'ready') {
    arc.style.setProperty('--off', '0');
    text.textContent = 'Ready. Nothing leaves your phone.';
  } else {
    arc.style.setProperty('--off', '100');
    text.textContent = S.engine.offline ? 'No connection. It continues when you are back online.'
      : WEBKIT ? 'ab3ath cannot run in this browser. Update iOS and try again.' : 'ab3ath cannot run in this browser. Open it in Chrome.';
  }
  // photos picked before the scanner is ready: say what we are waiting for
  if (S.screen === 'scan' && S.scan.running && S.scan.done === S.scan.startIndex) {
    $('scan-title').textContent = S.engine.state === 'ready' ? 'Finding people'
      : S.engine.pct > 0 && S.engine.pct < 100 ? `Getting ready ${S.engine.pct}%` : 'Getting ready';
  }
}

/* ---------------- screens ---------------- */
function go(screen) {
  if (S.screen === screen) return;
  const from = $('screen-' + S.screen);
  const to = $('screen-' + screen);
  const swap = () => {
    from.hidden = true;
    from.classList.remove('leaving');
    to.hidden = false;
    S.screen = screen;
    if (screen === 'home') demo.start();
    $('app').dataset.screen = screen;
    for (const d of document.querySelectorAll('.dock-inner')) {
      const on = d.dataset.for === screen;
      d.hidden = !on;
      if (on && !reduceMotion()) { d.classList.remove('entering'); void d.offsetWidth; d.classList.add('entering'); }
    }
    window.scrollTo(0, 0);
    if (!reduceMotion()) {
      to.classList.remove('entering'); void to.offsetWidth; to.classList.add('entering');
      setTimeout(() => to.classList.remove('entering'), 600);
    }
  };
  if (reduceMotion()) return swap();
  let swapped = false;
  const once = () => { if (!swapped) { swapped = true; swap(); } };
  from.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 120, easing: 'ease-out' }).onfinish = once;
  setTimeout(once, 180); // never wait on an animation that a busy or hidden page may not run
}

/* ---------------- picking and scanning ---------------- */
function pickPhotos() {
  S.picking = true;
  if (!S.scan.running) flight.set('pick');
  $('picker').click();
}
function donePicking() { S.picking = false; if (flight.note && flight.note.phase === 'pick') flight.clear(); }

$('picker').addEventListener('cancel', donePicking);
$('picker').addEventListener('change', (e) => {
  const files = Array.from(e.target.files || []);
  e.target.value = '';
  donePicking();
  if (files.length) scanFiles(files);
});

function extFor(type) { return type === 'image/png' ? 'png' : type === 'image/heic' ? 'heic' : type === 'image/webp' ? 'webp' : 'jpg'; }

async function scanFiles(files) {
  const fresh = S.screen !== 'results';
  if (fresh) resetBatch(false);
  const first = S.photos.length;
  const added = files.map((file) => {
    const id = S.nextPhoto++;
    const type = file.type || 'image/jpeg';
    return { id, file, shareFile: new File([file], `photo-${String(id).padStart(3, '0')}.${extFor(type)}`, { type }), thumbUrl: '', count: 0, error: null };
  });
  S.photos.push(...added);
  S.scan = { job: S.scan.job, running: true, total: S.photos.length, done: first, t0: performance.now(), stage: {}, startIndex: first, restarts: 0 };
  keepAwake(true);
  renderScanStart(fresh);
  go('scan');
  logEvent(`Scanning ${files.length} photos`);
  if (S.engine.state === 'error') startEngine();
  runScan();
}

/** Hands the photos that are not done yet to the scanner, as soon as it is ready. */
async function runScan() {
  const job = ++S.scan.job;
  S.scan.sent = false;
  flight.set('scan');
  try { await S.engine.ready; } catch (_) {
    if (!S.scan.running || S.scan.job !== job) return;
    toast(S.engine.offline ? 'No connection yet. ab3ath needs it the first time, to get ready.' : 'The scanner could not start on this phone.');
    dropUnscanned();
    return;
  }
  if (!S.scan.running || S.scan.job !== job) return;
  if (S.batchModel && S.batchModel !== S.faceModel && S.instances.length) {
    // The scanner moved to another mode with another face model. Fingerprints of two models cannot be compared,
    // so everything is scanned again and every face speaks the same language.
    S.instances = []; S.live = []; $('live-people').replaceChildren();
    for (const p of S.photos) {
      if (p.thumbUrl) URL.revokeObjectURL(p.thumbUrl);
      p.thumbUrl = ''; p.count = 0; p.error = null;
      const t = $('scan-grid').querySelector(`[data-photo="${p.id}"]`);
      if (t) { t.replaceChildren(); t.classList.add('pending'); }
    }
    S.scan.startIndex = 0; S.scan.done = 0; S.scan.stage = {}; S.scan.firstAt = 0;
    updateScanCount();
  }
  S.scan.sent = true;
  S.engine.quiet = 0;
  S.engine.worker.postMessage({ type: 'scan', jobId: job, base: S.scan.done, files: S.photos.slice(S.scan.done).map((p) => p.file) });
}

/**
 * The scanner failed or stopped answering in the middle of a batch. Start it again and carry on with the photos that
 * are left. Once can be bad luck (the phone was locked and took the graphics chip away). The same photo twice: on the
 * graphics chip, move to the processor and try it there; on the processor, that photo is the problem and is skipped.
 * Failures at two different photos, or no memory left, also move the phone to the next simpler mode.
 */
function recoverScan(why) {
  const at = S.scan.done, again = S.scan.stuckAt === at;
  logEvent(`The scanner stopped at photo ${at + 1} of ${S.scan.total}: ${why}`);
  S.scan.restarts++;
  S.scan.stuckAt = at;
  if (again && S.engine.mode !== 'gpu') onPhoto({ index: at, error: 'It stopped the scanner twice', decodeError: true });
  else if (again || S.scan.restarts > 1 || /memory|allocat/i.test(why)) stepDown(why);
  if (S.scan.done >= S.scan.total) { startEngine(); finishScan(); return; }
  if (S.scan.restarts > 10) { startEngine(); toast('The scanner keeps stopping on this phone. These are the photos it could check.'); dropUnscanned(); return; }
  $('scan-title').textContent = 'One moment';
  startEngine();
  runScan();
}

/** Ends a batch early with whatever was checked. */
function dropUnscanned() {
  S.scan.running = false;
  S.scan.job++; // ignore anything still coming
  const keep = new Set(S.instances.map((i) => i.photoId));
  S.photos = S.photos.filter((p) => p.thumbUrl || keep.has(p.id));
  if (!S.photos.length) { go('home'); return; }
  regroup();
  renderResults(true);
  go('results');
}

function renderScanStart(fresh) {
  $('scan-title').textContent = S.engine.state === 'ready' ? 'Finding people' : 'Getting ready';
  if (fresh) { $('scan-grid').replaceChildren(); $('live-people').replaceChildren(); S.live = []; }
  const frag = document.createDocumentFragment();
  for (const p of S.photos.slice(S.scan.startIndex)) frag.append(h('div', { class: 't pending', 'data-photo': p.id }));
  $('scan-grid').append(frag);
  updateScanCount();
}

function updateScanCount() {
  $('scan-done').textContent = String(S.scan.done);
  $('scan-total').textContent = String(S.scan.total);
  $('scan-bar').style.transform = `scaleX(${S.scan.total ? S.scan.done / S.scan.total : 0})`;
  // time left from the real pace since the first photo came back (not counting the warm-up wait)
  const done = S.scan.done - S.scan.startIndex, left = S.scan.total - S.scan.done;
  let eta = '';
  if (S.scan.firstAt && done >= 3 && left > 0) {
    const per = (performance.now() - S.scan.firstAt) / (done - 1);
    const s = Math.ceil((per * left) / 1000);
    eta = s <= 3 ? 'Almost done' : s < 60 ? `About ${s} s left` : `About ${Math.ceil(s / 60)} min left`;
  }
  $('scan-eta').textContent = eta;
}

function onPhoto(m) {
  const photo = S.photos[m.index];
  if (!photo) return;
  if (m.error && !m.decodeError) { recoverScan(m.error); return; } // the scanner's fault, not the photo's
  if (S.engine.state === 'ready') $('scan-title').textContent = 'Finding people';
  const tile = $('scan-grid').querySelector(`[data-photo="${photo.id}"]`);
  if (m.error) {
    photo.error = m.error;
    logEvent(`Photo ${photo.id} could not be read: ${m.error}`);
    if (tile) tile.classList.remove('pending');
  } else {
    const r = m.result;
    S.batchModel = S.faceModel;
    photo.thumbUrl = URL.createObjectURL(r.thumb);
    photo.count = r.instances.length;
    for (const k in r.timing) S.scan.stage[k] = (S.scan.stage[k] || 0) + r.timing[k];
    for (const inst of r.instances) {
      const it = {
        id: S.nextInst++, photoId: photo.id, face: inst.face, body: inst.body,
        avatarUrl: URL.createObjectURL(inst.avatar),
        size: inst.face ? inst.face.box[2] : inst.body.box[3] * 0.25,
      };
      S.instances.push(it);
      if (it.face) addLive(it);
    }
    if (tile) { tile.classList.remove('pending'); tile.append(h('img', { src: photo.thumbUrl, alt: '' })); }
  }
  if (!S.scan.firstAt) S.scan.firstAt = performance.now();
  S.scan.done++;
  updateScanCount();
}

/* quick, stable grouping for the live row while scanning (faces only) */
function addLive(inst) {
  const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
  let best = null, bs = -1;
  for (const g of S.live) {
    if (g.photos.has(inst.photoId)) continue;
    for (const d of g.descs) { const s = dot(d, inst.face.desc); if (s > bs) { bs = s; best = g; } }
  }
  for (const p of S.people) for (const d of p.descs || []) {
    const s = dot(d, inst.face.desc);
    if (s > bs && s >= prof().faceT + 0.04) {
      let g = S.live.find((x) => x.person === p.id);
      if (!g) { g = { descs: [], photos: new Set(), person: p.id, url: p.url || inst.avatarUrl, el: null }; S.live.push(g); }
      bs = s; best = g;
    }
  }
  if (best && bs >= prof().faceT + 0.04) {
    best.descs.push(inst.face.desc); best.photos.add(inst.photoId);
  } else {
    best = { descs: [inst.face.desc], photos: new Set([inst.photoId]), url: inst.avatarUrl, el: null };
    S.live.push(best);
  }
  renderLive(best);
}

function renderLive(g) {
  const box = $('live-people');
  if (!g.el) {
    if (box.children.length >= 40) return;
    g.el = h('div', { class: 'lp' }, h('img', { class: 'avatar', src: g.url, alt: '' }), h('b'));
    box.append(g.el);
  } else if (g.photos.size === 2 && !g.promoted) {
    // seen twice: probably a friend, not a passer-by. Move them up front.
    g.promoted = true;
    let i = 0;
    for (const el of box.children) { if (el === g.el || !el.dataset.promoted) break; i++; }
    if (box.children[i] !== g.el) {
      g.el.remove();
      box.insertBefore(g.el, box.children[i] || null);
      if (!reduceMotion()) g.el.animate([{ opacity: 0, transform: 'scale(0.7)' }, { opacity: 1, transform: 'none' }], { duration: 360, easing: 'cubic-bezier(0.34, 1.4, 0.64, 1)' });
    }
    g.el.dataset.promoted = '1';
  }
  const b = g.el.querySelector('b');
  const next = String(g.photos.size);
  if (b.textContent && b.textContent !== next && !reduceMotion()) {
    b.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.3)' }, { transform: 'scale(1)' }], { duration: 260, easing: 'cubic-bezier(0.34, 1.4, 0.64, 1)' });
  }
  b.textContent = next;
}

/** Keep the screen on while scanning, so a long batch is not paused by auto-lock. */
let wakeLock = null;
async function keepAwake(on) {
  try {
    if (on && !wakeLock && navigator.wakeLock) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } else if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch (_) { wakeLock = null; /* not allowed here (low battery, not visible): scanning still works */ }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && S.scan.running) keepAwake(true); });
setInterval(() => { if (!S.scan.running && wakeLock) keepAwake(false); }, 2000); // every way a scan can end lets the screen sleep again

function finishScan() {
  S.scan.running = false;
  flight.set('after');
  const ms = performance.now() - S.scan.t0;
  const n = S.scan.total - S.scan.startIndex;
  S.scan.lastMs = ms; S.scan.lastN = n;
  logEvent(`Scanned ${n} photos in ${(ms / 1000).toFixed(1)} s (${Math.round(ms / Math.max(1, n))} ms per photo)`);
  regroup();
  renderResults(true);
  go('results');
}

$('stop-scan').addEventListener('click', () => {
  if (!S.scan.running) return;
  S.engine.worker && S.engine.worker.postMessage({ type: 'cancel', jobId: S.scan.job });
  flight.set('after');
  logEvent('Scan stopped');
  dropUnscanned();
});

/* ---------------- grouping ---------------- */
/* Grouping only depends on the sightings, the saved people and the strictness. Hiding, merging and undo
 * re-run regroup() but change none of those, so the result is cached and copied (the steps below edit it). */
let groupCache = null;
function regroup() {
  const inst = S.instances;
  const key = [inst.length, inst.length && inst[0].id, inst.length && inst[inst.length - 1].id, S.settings.strict, S.faceModel,
    S.people.map((p) => `${p.id}:${(p.descs || []).length}`).join(',')].join('|');
  if (!groupCache || groupCache.key !== key) groupCache = { key, groups: groupPeople(inst, S.people, groupOpts()) };
  let groups = groupCache.groups.map((g) => ({ ...g, members: [...g.members], photos: new Set(g.photos), faces: [...g.faces], bodies: [...g.bodies], faceRefs: [...g.faceRefs] }));
  const owner = new Map();
  groups.forEach((g) => g.members.forEach((m) => owner.set(m.id, g)));
  for (const [a, b] of S.merges) {
    const ga = owner.get(a), gb = owner.get(b);
    if (!ga || !gb || ga === gb) continue;
    for (const m of gb.members) { ga.members.push(m); ga.photos.add(m.photoId); owner.set(m.id, ga); }
    ga.faces.push(...gb.faces); ga.bodies.push(...gb.bodies);
    if (ga.personId == null) ga.personId = gb.personId;
    gb.members = [];
  }
  groups = groups.filter((g) => g.members.length && !g.members.some((m) => S.hidden.has(m.id)));
  // how big each sighting is next to the biggest face (or body) in the same photo: friends are the subjects,
  // strangers in the background stay small in every photo they are in
  const bigF = new Map(), bigB = new Map(), nFaces = new Map();
  for (const i of S.instances) {
    if (i.face) { bigF.set(i.photoId, Math.max(bigF.get(i.photoId) || 0, i.face.box[2])); nFaces.set(i.photoId, (nFaces.get(i.photoId) || 0) + 1); }
    if (i.body) bigB.set(i.photoId, Math.max(bigB.get(i.photoId) || 0, i.body.box[3]));
  }
  const prom = (m) => (m.face ? m.face.box[2] / (bigF.get(m.photoId) || 1) : m.body ? m.body.box[3] / (bigB.get(m.photoId) || 1) : 0);
  const pr = prof();
  const clearFace = (m) => m.face && (m.face.q == null || pr.qCore == null || m.face.q >= pr.qCore) && !(pr.sMin && m.face.score != null && m.face.score < pr.sMin);
  S.byInstance = new Map();
  for (const g of groups) {
    g.anchor = Math.min(...g.members.map((m) => m.id));
    for (const m of g.members) S.byInstance.set(m.id, g);
    const person = g.personId != null ? S.people.find((p) => p.id === g.personId) : null;
    let name = person ? person.name : '';
    if (!name) for (const m of g.members) if (S.names.has(m.id)) { name = S.names.get(m.id); break; }
    g.name = name;
    const best = [...g.members].sort((a, b) => (b.face ? 1e6 : 0) + b.size - ((a.face ? 1e6 : 0) + a.size))[0];
    g.avatar = person && person.url && !g.members.some((m) => m.face) ? person.url : best.avatarUrl;
    g.faceless = !g.members.some((m) => m.face);
    g.prom = Math.max(...g.members.map(prom));
    g.clear = g.members.some(clearFace);
    // how much of a subject they ever are: their biggest clear face (a blurry face or a body doesn't count), or,
    // with no clear face anywhere, their biggest sighting in a photo that isn't a crowd
    g.subject = g.clear ? Math.max(...g.members.filter(clearFace).map(prom))
      : Math.max(0, ...g.members.filter((m) => (nFaces.get(m.photoId) || 0) <= CROWD).map(prom));
  }
  S.groups = groups;
}

/** a user decision stored under any instance id resolves to whichever group holds it now */
function decisionFor(map, g) {
  for (const m of g.members) if (map.has(m.id)) return map.get(m.id);
  return null;
}
function excludedFor(g) {
  const out = new Set();
  for (const m of g.members) { const s = S.excluded.get(m.id); if (s) s.forEach((x) => out.add(x)); }
  return out;
}
function photosFor(g) {
  const ids = new Set(g.photos);
  if (S.settings.noFace) for (const p of S.photos) if (!p.count && !p.error) ids.add(p.id);
  const ex = excludedFor(g);
  return S.photos.filter((p) => ids.has(p.id) && !ex.has(p.id));
}
/** which photos already went to this person (tracked by photo, so edits never confuse it) */
function sentSetFor(g) {
  const out = new Set();
  for (const m of g.members) { const s = S.sent.get(m.id); if (s) s.forEach((x) => out.add(x)); }
  return out;
}
function markSent(g, ids) {
  let s = S.sent.get(g.anchor);
  if (!s) { s = new Set(); S.sent.set(g.anchor, s); }
  ids.forEach((id) => s.add(id));
}
/** { total, left, done }: left = photos not sent yet */
function sendState(g) {
  const all = photosFor(g);
  const sent = sentSetFor(g);
  const left = all.filter((p) => !sent.has(p.id)).length;
  return { total: all.length, left, done: all.length > 0 && left === 0, partial: left > 0 && left < all.length };
}
/** Who is listed (tested on hand-checked photos, see NIGHT.md). A subject: a clear face at least SUBJECT of the
 *  biggest face in its photo (someone with no clear face anywhere: a sighting that big in a photo of at most CROWD faces).
 *  - main list: named people, and anyone whose face shows up in 2+ photos and who is a subject in at least one;
 *  - "More people": a clear face seen once that is a subject;
 *  - not listed: strangers who are only ever small or blurry behind your friends (however many photos they are
 *    in), uncertain faces the app would not match (the "same person shown again" fragments), lone sightings with
 *    no face. "More people" went from e.g. 236 to 34 entries on the wedding set (build 48). Main list, 10 test
 *    nights, 185 borderline groups checked by eye: background people hidden 5 -> 27 of 106 (wedding 4 -> 11 of 20),
 *    real subjects hidden 0 of 47, crowd regulars 0 of 17, the 366 clearer groups untouched; same with the mbf model.
 *    Still listed: guests or audience as big as half the main face, who look like the back row of a group photo. */
const SUBJECT = 0.45, CROWD = 6;
const isMain = (g) => !!g.name || (g.photos.size > 1 && !g.faceless && g.subject >= SUBJECT);
const isOnce = (g) => !isMain(g) && g.photos.size === 1 && g.clear && g.subject >= SUBJECT;
const mainGroups = () => S.groups.filter(isMain).sort((a, b) => b.photos.size - a.photos.size);
const onceGroups = () => S.groups.filter(isOnce).sort((a, b) => b.photos.size - a.photos.size);

/* ---------------- results ---------------- */
function renderResults(animate) {
  if (inlineAnchor != null) { rowsStale = true; return; } // someone is typing a name in a row: rebuilding would drop it
  const main = mainGroups(), once = onceGroups();
  const noPeople = S.photos.filter((p) => !p.count && !p.error).length;
  const who = main.length ? `${plural(main.length, 'person', 'people')}.`
    : once.length ? `${plural(once.length, 'person', 'people')}.` : 'Nobody.';
  $('results-title').replaceChildren(`${plural(S.photos.length, 'photo', 'photos')}.`, h('br'), h('em', {}, who));
  parkPanel();
  if (!main.length && once.length) $('others').open = true; // nothing up top, so show them straight away
  $('results-sub').textContent = (noPeople ? `${noPeople} with nobody in ${noPeople === 1 ? 'it' : 'them'}${S.settings.noFace && main.length ? ', sent to everyone' : ''}. ` : '')
    + (main.length ? 'Tap someone to see their photos or fix a mix-up.' : '');
  const list = $('people-list');
  // FLIP: rows that stay glide to their new place, new rows fade in, instead of jumping
  const before = animate ? null : flipCapture(list);
  list.replaceChildren(...main.map((g, i) => personRow(g, animate ? i : -1)));
  if (before) flipPlay(list, before);
  if (!main.length) list.append(h('li', { class: 'sub', style: 'padding:16px 0' }, once.length ? 'Everyone here shows up in just one photo. You can still send each their photo.' : 'No people found in these photos.'));
  $('others').hidden = !once.length;
  $('others-label').textContent = `More people (${once.length})`;
  $('others-list').replaceChildren(...once.map((g) => personRow(g, -1)));
  $('send-all').disabled = !main.length;
  placePanel(false);
}

function flipCapture(container) {
  const m = new Map();
  if (S.screen !== 'results' || reduceMotion()) return m;
  for (const li of container.children) if (li.dataset.anchor) m.set(li.dataset.anchor, li.getBoundingClientRect().top);
  return m;
}
function flipPlay(container, before) {
  if (!before.size) return;
  for (const li of container.children) {
    if (!li.dataset.anchor) continue;
    const old = before.get(li.dataset.anchor);
    const now = li.getBoundingClientRect().top;
    if (old == null) li.animate([{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: 280, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' });
    else if (Math.abs(old - now) > 1) li.animate([{ transform: `translateY(${old - now}px)` }, { transform: 'none' }], { duration: 340, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' });
  }
}

const justSent = new Set();
function personRow(g, staggerIndex) {
  const st = sendState(g);
  const n = st.total;
  const done = st.done;
  const name = g.name || 'Add a name';
  const meta = h('span', { class: 'meta' }, st.partial ? `${st.left} left` : String(n));
  if (g.faceless) meta.prepend(h('span', { class: 'badge', title: 'Matched by outfit' }, icon('shirt')));
  const main = h('button', { class: 'row-main', type: 'button',
    onclick: (e) => (!g.name && e.target.closest('.row-name') ? nameInRow(g.anchor, e.currentTarget) : openPerson(g.anchor)),
    'aria-label': `${g.name || 'Unnamed person'}, ${plural(n, 'photo', 'photos')}. Open to name or fix` },
    h('img', { class: 'avatar', src: g.avatar, alt: '' }),
    h('span', { class: 'row-name' + (g.name ? '' : ' unnamed') }, name), meta);
  const pop = done && justSent.has(g.anchor);
  if (pop) justSent.delete(g.anchor);
  const pill = h('button', { class: 'pill' + (done ? ' done' : '') + (pop ? ' pop' : ''), type: 'button', 'aria-label': `Send ${n} photos to ${g.name || 'this person'}` },
    done ? 'Sent' : 'Send');
  pill.addEventListener('click', () => shareGroup(g, pill));
  const li = h('li', { class: 'row' + (saCurrent() === g ? ' next' : ''), 'data-anchor': g.anchor }, main, pill);
  if (staggerIndex >= 0 && staggerIndex < 12 && !reduceMotion()) { li.classList.add('entering'); li.style.animationDelay = `${60 + staggerIndex * 45}ms`; }
  return li;
}

/** "Add a name": the words turn into a text box right there in the row. Type, press Done, saved.
 *  (The rest of the row still opens their photos.) */
let inlineAnchor = null, rowsStale = false;
function nameInRow(anchor, main) {
  const g = S.byInstance.get(anchor);
  if (!g) return;
  if (panelOpen && currentGroup() === g) { $('ps-name').focus(); return; } // their card is open: it has a name box
  const input = h('input', { class: 'row-input', type: 'text', placeholder: 'Type their name', autocomplete: 'off',
    autocapitalize: 'words', autocorrect: 'off', spellcheck: 'false', enterkeyhint: 'done', maxlength: '40', 'aria-label': 'Name' });
  // an input can't sit inside a button: show a look-alike line in its place, with the same picture and count
  const box = h('div', { class: 'row-main editing' }, main.querySelector('.avatar').cloneNode(true), input, main.querySelector('.meta').cloneNode(true));
  main.hidden = true;
  main.before(box);
  inlineAnchor = anchor;
  input.focus(); // inside the tap, or iPhone won't bring the keyboard up
  let done = false;
  const finish = async (save) => {
    if (done) return;
    done = true;
    inlineAnchor = null;
    if (save && input.value.trim()) await commitName(S.byInstance.get(anchor) || g, input);
    if (box.isConnected) { box.remove(); main.hidden = false; } // nothing saved: put the line back as it was
    if (rowsStale) { rowsStale = false; refreshRows(); }
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); input.blur(); }
    else if (e.key === 'Escape') { e.preventDefault(); input.value = ''; input.blur(); }
  });
  input.addEventListener('blur', () => finish(true));
}

/* ---------------- sharing ---------------- */
let shareBusy = false;
/** Must run straight from a tap: no awaiting before navigator.share, or the phone refuses. */
function shareGroup(g, btn) {
  if (shareBusy) return Promise.resolve(false);
  const all = photosFor(g);
  if (!all.length) { toast('No photos left for this person.'); return Promise.resolve(false); }
  const sentSet = sentSetFor(g);
  const left = all.filter((p) => !sentSet.has(p.id));
  const pool = left.length ? left : all; // everything sent already: send it all again
  const size = S.settings.batch > 0 ? S.settings.batch : pool.length;
  const slice = pool.slice(0, size);
  const files = slice.map((p) => p.shareFile);
  const who = g.name || 'this person';
  if (!navigator.share || !navigator.canShare) {
    toast('This browser cannot share photos to other apps. Open ab3ath on your phone to send them.');
    logEvent('Share not supported here');
    return Promise.resolve(false);
  }
  if (!navigator.canShare({ files })) {
    toast(`Your phone would not share ${files.length} photos at once. Try fewer per share in Settings.`);
    logEvent(`canShare false for ${files.length} files`);
    return Promise.resolve(false);
  }
  shareBusy = true;
  if (btn) btn.classList.add('busy');
  const t0 = performance.now();
  return navigator.share({ files }).then(() => {
    markSent(g, slice.map((p) => p.id));
    const remaining = pool.length - slice.length;
    logEvent(`Shared ${who}: ${slice.length} photos, ${remaining} left (${Math.round(performance.now() - t0)} ms)`);
    if (remaining > 0) toast(`${slice.length} sent. Tap Send for the next ${Math.min(size, remaining)}.`);
    else justSent.add(g.anchor);
    return remaining === 0;
  }).catch((e) => {
    if (e && e.name === 'AbortError') logEvent(`Share cancelled: ${who}`);
    else { logEvent(`Share failed: ${who}: ${e && e.name} ${e && e.message}`); toast('Sharing did not work. Try again.'); }
    return false;
  }).finally(() => {
    shareBusy = false;
    if (btn) btn.classList.remove('busy');
    refreshRows();
    if (panelOpen) fillPersonSheet();
  });
}

function refreshRows() {
  if (S.screen !== 'results') return;
  renderResults(false);
}

/* ---------------- sheets ---------------- */
let openSheetId = null;
function openSheet(id) {
  const root = $(id);
  if (openSheetId && openSheetId !== id) closeSheet(openSheetId, true);
  openSheetId = id;
  root.hidden = false;
  root.classList.remove('closing');
  const sheet = root.querySelector('.sheet');
  sheet.style.transform = '';
  void sheet.offsetHeight;
  root.classList.add('open');
  document.body.style.overflow = 'hidden';
}
function closeSheet(id, instant) {
  const root = $(id);
  if (root.hidden) return;
  if (openSheetId === id) openSheetId = null;
  const sheet = root.querySelector('.sheet');
  const done = () => { root.hidden = true; root.classList.remove('closing'); sheet.style.transform = ''; };
  document.body.style.overflow = '';
  if (instant || reduceMotion()) { root.classList.remove('open'); done(); return; }
  root.classList.add('closing');
  root.classList.remove('open');
  sheet.style.transform = '';
  let finished = false;
  const fin = () => { if (finished) return; finished = true; done(); };
  sheet.addEventListener('transitionend', fin, { once: true });
  setTimeout(fin, 400);
  if (id === 'sheet-person') commitName();
}

for (const root of document.querySelectorAll('.sheet-root')) {
  root.querySelector('.scrim').addEventListener('click', () => closeSheet(root.id));
  const sheet = root.querySelector('.sheet');
  const handles = [root.querySelector('.grab'), root.querySelector('.ps-head')].filter(Boolean);
  let drag = null;
  const down = (e) => {
    if (e.target.closest('input, button, select')) return;
    drag = { y: e.clientY, t: performance.now(), dy: 0, id: e.pointerId, lastY: e.clientY, lastT: performance.now(), v: 0 };
    sheet.classList.add('dragging');
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const move = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const dy = e.clientY - drag.y;
    const now = performance.now();
    drag.v = (e.clientY - drag.lastY) / Math.max(1, now - drag.lastT);
    drag.lastY = e.clientY; drag.lastT = now;
    drag.dy = dy;
    // past the top it resists, the further you pull the less it moves
    const y = dy >= 0 ? dy : -Math.sqrt(-dy) * 2;
    sheet.style.transform = `translateY(${y}px)`;
  };
  const up = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    sheet.classList.remove('dragging');
    const { dy, v } = drag;
    drag = null;
    if (dy > 110 || v > 0.55) closeSheet(root.id);
    else sheet.style.transform = '';
  };
  for (const el of handles) {
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  }
}
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && openSheetId) closeSheet(openSheetId); });

/* ---------------- person sheet ---------------- */
let personAnchor = null, panelOpen = false;
function currentGroup() { return personAnchor != null ? S.byInstance.get(personAnchor) : null; }

/** Tap a name: their photos open right under it. Tap again (or another name) to close. */
function openPerson(anchor) {
  const cur = currentGroup();
  if (panelOpen && cur && cur === S.byInstance.get(anchor)) { closePerson(); return; }
  if (panelOpen) commitName();
  personAnchor = anchor;
  panelOpen = true;
  $('ps-merge-pick').hidden = true;
  $('ps-merge').classList.remove('on');
  fillPersonSheet();
  placePanel(true);
}
function closePerson() {
  if (!panelOpen) return;
  commitName();
  panelOpen = false;
  const panel = $('person-panel');
  const li = panel.closest('.row');
  if (li) li.classList.remove('open');
  panel.hidden = true;
  document.body.append(panel);
}
/** rows get rebuilt on every change: keep the panel in the page while they are */
function parkPanel() {
  const panel = $('person-panel');
  if (panel.parentNode !== document.body) document.body.append(panel);
}
function placePanel(scroll) {
  if (!panelOpen) return;
  const g = currentGroup();
  const li = g && document.querySelector(`.rows [data-anchor="${g.anchor}"]`);
  if (!li) { closePerson(); return; }
  const panel = $('person-panel');
  if (panel.parentNode !== li) li.append(panel);
  li.classList.add('open');
  panel.hidden = false;
  if (scroll) requestAnimationFrame(() => li.scrollIntoView({ block: 'nearest', behavior: reduceMotion() ? 'auto' : 'smooth' }));
}
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && panelOpen && !openSheetId && document.activeElement !== $('ps-name')) closePerson(); });

function fillPersonSheet() {
  const g = currentGroup();
  if (!g) { closePerson(); return; }
  const all = [...g.photos];
  if (S.settings.noFace) for (const p of S.photos) if (!p.count && !p.error && !all.includes(p.id)) all.push(p.id);
  const ex = excludedFor(g);
  const chosen = all.filter((id) => !ex.has(id)).length;
  $('ps-avatar').src = g.avatar;
  if (document.activeElement !== $('ps-name')) $('ps-name').value = g.name || '';
  $('ps-meta').textContent = g.faceless ? 'Matched by outfit, not by face.' : '';
  $('ps-meta').hidden = !g.faceless;
  renderSuggestion(g);
  const grid = $('ps-grid');
  grid.replaceChildren(...S.photos.filter((p) => all.includes(p.id)).map((p) => {
    const t = h('button', { class: 't' + (ex.has(p.id) ? ' off' : ''), type: 'button', 'aria-pressed': ex.has(p.id) ? 'false' : 'true', 'aria-label': 'Photo' },
      h('img', { src: p.thumbUrl, alt: '', loading: 'lazy' }), h('span', { class: 'tick' }, icon('check')));
    t.addEventListener('click', () => { if (t.dataset.held) { delete t.dataset.held; return; } toggleExclude(g, p.id, t); });
    holdToPreview(t, p);
    return t;
  }));
  updateSheetSend(g);
}

/* ---------------- press and hold a photo to see it bigger ---------------- */
let lightboxUrl = '';
function holdToPreview(el, photo) {
  let timer = 0, x = 0, y = 0;
  const cancel = () => { clearTimeout(timer); timer = 0; };
  el.addEventListener('pointerdown', (e) => {
    x = e.clientX; y = e.clientY;
    timer = setTimeout(() => { el.dataset.held = '1'; openLightbox(photo); }, 420);
  });
  el.addEventListener('pointermove', (e) => { if (timer && Math.hypot(e.clientX - x, e.clientY - y) > 8) cancel(); }); // it was a scroll
  el.addEventListener('pointerup', cancel);
  el.addEventListener('pointercancel', cancel);
  el.addEventListener('contextmenu', (e) => e.preventDefault()); // no long-press callout on top of ours
}
function openLightbox(photo) {
  if (lightboxUrl) URL.revokeObjectURL(lightboxUrl);
  lightboxUrl = URL.createObjectURL(photo.file); // full photo, not the small thumbnail
  $('lightbox-img').src = lightboxUrl;
  $('lightbox').hidden = false;
}
function closeLightbox() {
  const lb = $('lightbox');
  if (lb.hidden) return;
  if (reduceMotion()) { lb.hidden = true; return; }
  lb.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160, easing: 'ease-out' }).onfinish = () => { lb.hidden = true; };
  setTimeout(() => { lb.hidden = true; }, 220);
}
$('lightbox').addEventListener('click', closeLightbox);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('lightbox').hidden) { e.stopImmediatePropagation(); closeLightbox(); } }, true);

/** Unnamed, but looks a bit like someone saved (not enough to be sure): offer them as one tap. */
function suggestPeople(g) {
  if (g.name || !S.people.length) return [];
  const faces = g.members.filter((m) => m.face).map((m) => m.face.desc);
  if (!faces.length) return [];
  const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
  const scored = S.people.map((p) => {
    const sims = [];
    for (const f of faces.slice(0, 12)) for (const d of (p.descs || []).slice(0, 20)) sims.push(dot(f, d));
    sims.sort((a, b) => b - a);
    const top = sims.slice(0, 3);
    return { p, s: top.length ? top.reduce((x, y) => x + y, 0) / top.length : -1 };
  }).filter((x) => x.s >= prof().suggestT).sort((a, b) => b.s - a.s); // test sets: strangers stay under ~0.39
  return scored.slice(0, 2).map((x) => x.p);
}

function renderSuggestion(g) {
  const box = $('ps-suggest');
  const sugg = suggestPeople(g);
  box.hidden = !sugg.length;
  if (!sugg.length) { box.replaceChildren(); return; }
  box.replaceChildren(h('span', { class: 'q' }, 'Is this'), ...sugg.map((p) => {
    const b = h('button', { class: 'chip person', type: 'button' }, h('img', { src: p.url, alt: '' }), p.name + '?');
    b.addEventListener('click', () => { $('ps-name').value = p.name; commitName(); });
    return b;
  }));
}

function sendLabel(g) {
  const st = sendState(g);
  if (!st.total) return 'Nothing selected';
  if (st.done) return `Sent. Send ${st.total} again`;
  if (st.partial) return `Send the other ${st.left}`;
  return `Send ${plural(st.total, 'photo', 'photos')}`;
}
function updateSheetSend(g) {
  const btn = $('ps-send');
  btn.querySelector('span').textContent = sendLabel(g);
  btn.disabled = sendState(g).total === 0;
}

function toggleExclude(g, photoId, tile) {
  let set = S.excluded.get(g.anchor);
  if (!set) { set = new Set(); S.excluded.set(g.anchor, set); }
  const all = excludedFor(g);
  if (all.has(photoId)) { for (const m of g.members) { const s = S.excluded.get(m.id); if (s) s.delete(photoId); } }
  else set.add(photoId);
  tile.classList.toggle('off');
  tile.setAttribute('aria-pressed', tile.classList.contains('off') ? 'false' : 'true');
  updateSheetSend(g);
  refreshRows();
}

$('ps-send').addEventListener('click', () => { const g = currentGroup(); if (g) shareGroup(g, $('ps-send')); });

$('ps-name').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('ps-name').blur(); } });
$('ps-name').addEventListener('blur', () => commitName());

/**
 * What gets remembered must be clean: one wrong face saved under a name would pull that other
 * person in on every future night. Keep only faces that agree with the rest of the group.
 */
function coreFaces(members) {
  if (members.length < 3) return members;
  const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
  const score = members.map((m, i) => {
    let s = 0;
    members.forEach((o, j) => { if (i !== j) s += dot(m.face.desc, o.face.desc); });
    return s / (members.length - 1);
  });
  const sorted = [...score].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  const bar = Math.max(prof().coreMin, median - 0.15);
  const kept = members.filter((_, i) => score[i] >= bar);
  return kept.length ? kept : members;
}

let naming = false;
/** Save the name typed for a group: in their open card (the default) or right in their row. */
async function commitName(g = currentGroup(), input = $('ps-name')) {
  if (!g || naming) return;
  let name = input.value.trim().replace(/\s+/g, ' ').slice(0, 40);
  if (name === (g.name || '')) return;
  naming = true;
  try {
    const oldName = g.name || '';
    const oldNames = new Map([...S.names].filter(([id]) => g.members.some((m) => m.id === id)));
    const person = g.personId != null ? S.people.find((x) => x.id === g.personId) : null;
    if (!name) {
      // clearing the name forgets it: for this batch, and the saved person if this group was one
      for (const m of g.members) S.names.delete(m.id);
      if (person) {
        const { url, descs, ...rec } = person;
        await db.del(person.id);
        await loadPeople();
        logEvent(`Forgot ${person.name}`);
        toast(`Forgot ${person.name}.`, 'Undo', async () => {
          await db.put(rec); await loadPeople();
          for (const [id, n] of oldNames) S.names.set(id, n);
          regroup(); refreshRows(); renderHomePeople(); if (panelOpen) fillPersonSheet();
        });
      }
    } else {
      // the same name on another group in these photos means it is the same person: join them
      const other = S.groups.find((x) => x !== g && x.name && x.name.toLowerCase() === name.toLowerCase());
      let merged = null;
      if (other) {
        if ([...other.photos].some((id) => g.photos.has(id))) {
          toast(`${other.name} is someone else in some of these photos, so they stay apart.`);
          input.value = oldName;
          return;
        }
        merged = [other.anchor, g.anchor];
        S.merges.push(merged);
        name = other.name; // keep the spelling already in use
      }
      S.names.set(g.anchor, name);
      const faces = coreFaces(g.members.filter((m) => m.face)).sort((a, b) => b.size - a.size);
      if (faces.length) {
        let p = S.people.find((x) => x.name.toLowerCase() === name.toLowerCase());
        if (!p && person) p = person;
        const before = p ? (({ url, descs, ...r }) => r)(p) : null;
        const descs = faces.slice(0, 30).map((m) => Float32Array.from(m.face.desc));
        const avatar = p && p.avatar && merged ? p.avatar : await (await fetch(faces[0].avatarUrl)).blob();
        const now = Date.now();
        // fingerprints are kept per face model (they only compare within one model)
        const byModel = { ...((p && p.faces) || {}), [S.faceModel]: [...descs, ...((p && p.descs) || [])].slice(0, 40) };
        const rec = p
          ? { id: p.id, name, faces: byModel, avatar, createdAt: p.createdAt, updatedAt: now }
          : { name, faces: byModel, avatar, createdAt: now, updatedAt: now };
        await db.put(rec);
        await loadPeople();
        try { if (navigator.storage && navigator.storage.persist) S.persisted = await navigator.storage.persist(); } catch (_) { /* ignore */ }
        logEvent(`Saved ${name} (${descs.length} face samples)`);
        const undo = async () => {
          if (merged) S.merges = S.merges.filter((x) => x !== merged);
          for (const m of g.members) S.names.delete(m.id);
          for (const [id, n] of oldNames) S.names.set(id, n);
          if (before) await db.put(before);
          else { const created = S.people.find((x) => x.name === name); if (created) await db.del(created.id); }
          await loadPeople();
          regroup(); refreshRows(); renderHomePeople(); if (panelOpen) fillPersonSheet();
        };
        if (merged) toast(`Joined with ${other.name}: same person.`, 'Undo', undo);
        else if (!p) toast(`Saved. ab3ath will know ${name} next time.`);
      } else {
        logEvent(`Named ${name} for this batch (no clear face to remember)`);
        toast(merged ? `Joined with ${other.name}.` : `${name} has no clear face, so the name is kept for these photos only.`);
      }
    }
    regroup();
    refreshRows();
    renderHomePeople();
    if (panelOpen) fillPersonSheet();
  } catch (e) {
    logEvent('Naming failed: ' + (e && e.message));
    toast('Could not save that name.');
  } finally { naming = false; }
}

$('ps-merge').addEventListener('click', () => {
  const pick = $('ps-merge-pick');
  const g = currentGroup();
  if (!g) return;
  const open = pick.hidden;
  pick.hidden = !open;
  $('ps-merge').classList.toggle('on', open);
  if (!open) return;
  const others = S.groups.filter((x) => x !== g && ![...x.photos].some((id) => g.photos.has(id)))
    .sort((a, b) => b.photos.size - a.photos.size).slice(0, 24);
  $('ps-merge-list').replaceChildren(...(others.length ? others.map((o) => {
    const b = h('button', { type: 'button', class: 'person-mini', 'aria-label': o.name || 'Unnamed person' },
      h('img', { class: 'avatar md', src: o.avatar, alt: '' }), h('span', {}, o.name || `${o.photos.size} photos`));
    b.addEventListener('click', () => mergeInto(g, o));
    return b;
  }) : [h('span', { class: 'muted' }, 'Nobody else to merge with.')]));
});

function mergeInto(g, other) {
  S.merges.push([g.anchor, other.anchor]);
  logEvent(`Merged two groups (${g.photos.size} + ${other.photos.size} photos)`);
  const keep = g.anchor;
  regroup();
  personAnchor = S.byInstance.has(keep) ? keep : other.anchor;
  $('ps-merge-pick').hidden = true;
  $('ps-merge').classList.remove('on');
  fillPersonSheet();
  refreshRows();
  toast('Merged.');
}

$('ps-hide').addEventListener('click', () => {
  const g = currentGroup();
  if (!g) return;
  const ids = g.members.map((m) => m.id);
  ids.forEach((id) => S.hidden.add(id));
  closePerson();
  regroup();
  refreshRows();
  toast('Removed from the list.', 'Undo', () => { ids.forEach((id) => S.hidden.delete(id)); regroup(); refreshRows(); });
});

/* ---------------- send to everyone: one tap per friend, right in the list ---------------- */
// Each WhatsApp share needs its own tap, so the big button walks down the list: it names
// who is next, the row lights up, one tap sends to them, and it moves on.
const SA = { active: false, queue: [], i: 0 };
function saCurrent() { return SA.active ? S.byInstance.get(SA.queue[SA.i]) || null : null; }
function saAdvance() {
  while (SA.i < SA.queue.length) {
    const g = S.byInstance.get(SA.queue[SA.i]);
    if (g && photosFor(g).length && !sendState(g).done) return;
    SA.i++;
  }
  saStop();
  toast('Everyone has their photos.');
}
function saStop() { SA.active = false; SA.queue = []; SA.i = 0; renderSendAll(); refreshRows(); }
function renderSendAll() {
  const g = saCurrent();
  const btn = $('send-all');
  btn.classList.toggle('next', !!g);
  btn.querySelector('span').textContent = g ? `Send to ${g.name || 'this person'} · ${SA.i + 1} of ${SA.queue.length}` : 'Send to everyone';
  $('sa-line').hidden = !!g;
  $('sa-skip').hidden = !g;
  $('sa-stop').hidden = !g;
}
function scrollToNext() {
  const g = saCurrent();
  const li = g && document.querySelector(`#people-list [data-anchor="${g.anchor}"]`);
  if (li) li.scrollIntoView({ block: 'center', behavior: reduceMotion() ? 'auto' : 'smooth' });
}
$('send-all').addEventListener('click', () => {
  if (!SA.active) {
    SA.queue = mainGroups().filter((g) => photosFor(g).length && !sendState(g).done).map((g) => g.anchor);
    if (!SA.queue.length) { toast('Everyone already has their photos.'); return; }
    SA.active = true; SA.i = 0;
    renderSendAll(); refreshRows(); scrollToNext();
    return;
  }
  const g = saCurrent();
  if (!g) { SA.i++; saAdvance(); renderSendAll(); return; }
  shareGroup(g, $('send-all')).then((complete) => {
    if (complete) { SA.i++; saAdvance(); }
    renderSendAll(); refreshRows(); scrollToNext();
  });
});
$('sa-skip').addEventListener('click', () => { SA.i++; saAdvance(); if (SA.active) { renderSendAll(); refreshRows(); scrollToNext(); } });
$('sa-stop').addEventListener('click', saStop);

/* ---------------- settings ---------------- */
function saveSettings() { local.set('settings', { noFace: S.settings.noFace, batch: S.settings.batch, strict: S.settings.strict, v: 2 }); }

$('open-settings').addEventListener('click', () => { fillSettings(); openSheet('sheet-settings'); });

function fillSettings() {
  $('st-noface').checked = S.settings.noFace;
  $('st-batch').value = String(S.settings.batch);
  $('st-strict').value = String(S.settings.strict);
  $('st-strict').style.setProperty('--fill', `${S.settings.strict * 25}%`);
  $('st-strict-label').textContent = (STRICT[S.settings.strict] || STRICT[2]).label;
  const list = $('st-people');
  list.replaceChildren(...(S.people.length ? S.people.map((p) => {
    const forget = h('button', { class: 'forget', type: 'button' }, 'Forget');
    forget.addEventListener('click', async () => {
      if (!confirm(`Forget ${p.name}? You will need to name them again next time.`)) return;
      try { await db.del(p.id); } catch (_) { /* ignore */ }
      await loadPeople();
      logEvent(`Forgot ${p.name}`);
      regroup(); refreshRows(); renderHomePeople(); fillSettings();
    });
    return h('div', { class: 'list-row' }, h('span', { class: 'person-line' }, h('img', { class: 'avatar sm', src: p.url, alt: '' }), h('span', {}, p.name)), forget);
  }) : [h('div', { class: 'list-row muted' }, 'Name someone and they are recognised next time.')]));
  $('st-report').textContent = reportText();
  $('st-gpu').hidden = !local.get('mode', null);
}

$('st-gpu').addEventListener('click', async () => {
  if (S.scan.running) { toast('Wait for the scan to finish first.'); return; }
  local.del('mode');
  S.engine.mode = await bestMode();
  logEvent(`Trying ${S.engine.mode} mode again`);
  startEngine();
  $('st-gpu').hidden = true;
  toast('Trying the faster mode again. If it fails, the app switches back by itself.');
});

$('st-noface').addEventListener('change', (e) => { S.settings.noFace = e.target.checked; saveSettings(); refreshRows(); });
$('st-batch').addEventListener('change', (e) => { S.settings.batch = parseInt(e.target.value, 10) || 0; saveSettings(); });
$('st-strict').addEventListener('input', (e) => {
  S.settings.strict = parseInt(e.target.value, 10);
  e.target.style.setProperty('--fill', `${S.settings.strict * 25}%`);
  $('st-strict-label').textContent = STRICT[S.settings.strict].label;
  saveSettings();
  if (S.instances.length) { regroup(); refreshRows(); }
});
$('st-reset').addEventListener('click', () => {
  if (S.photos.length && !confirm('Clear these photos and start over? Saved people stay.')) return;
  resetBatch(true);
  if (SA.active) saStop();
  closePerson();
  closeSheet('sheet-settings');
  go('home');
});
$('st-copy').addEventListener('click', async () => {
  const text = reportText();
  try { await navigator.clipboard.writeText(text); toast('Report copied. Paste it in the chat.'); return; } catch (_) { /* try the old way */ }
  const ta = h('textarea', { style: 'position:fixed;top:0;left:0;opacity:0;font-size:16px', readonly: true });
  ta.value = text;
  document.body.append(ta);
  ta.select(); ta.setSelectionRange(0, text.length);
  let ok = false;
  try { ok = document.execCommand('copy'); } catch (_) { ok = false; }
  ta.remove();
  toast(ok ? 'Report copied. Paste it in the chat.' : 'Could not copy. Press and hold the text to copy it.');
});

function resetBatch(log) {
  if (S.scan.running) { S.engine.worker && S.engine.worker.postMessage({ type: 'cancel', jobId: S.scan.job }); S.scan.running = false; S.scan.job++; }
  S.batchModel = null;
  for (const p of S.photos) if (p.thumbUrl) URL.revokeObjectURL(p.thumbUrl);
  for (const i of S.instances) URL.revokeObjectURL(i.avatarUrl);
  S.photos = []; S.instances = []; S.groups = []; S.byInstance = new Map();
  S.names.clear(); S.merges = []; S.hidden.clear(); S.excluded.clear(); S.sent.clear(); S.live = [];
  if (log) logEvent('Started over');
}

function reportText() {
  const e = S.engine.stats || {};
  const n = S.instances.length;
  const scanned = S.photos.filter((p) => p.thumbUrl).length;
  const st = S.scan.stage || {};
  const per = (k) => (scanned && st[k] != null ? Math.round(st[k] / scanned) + ' ms' : '-');
  return [
    `Device: ${navigator.userAgent}`,
    `Home Screen app: ${navigator.standalone === true || matchMedia('(display-mode: standalone)').matches ? 'yes' : 'no'}`,
    `Engine: ${e.backend || S.engine.state}${e.model ? `, face model ${e.model}` : ''}${e.threads ? `, ${e.threads} thread(s)` : ''}, ${S.engine.mode} mode${e.runtime ? `, ${e.runtime} runtime` : ''}${e.check != null ? `, self-check ${e.check}` : ''}`,
    `Model download ${e.downloadMs ?? '-'} ms, setup ${e.createMs ?? '-'} ms, warm-up ${e.warmupMs ?? '-'} ms`,
    `Photos scanned: ${scanned}${S.scan.lastN ? `, last batch ${S.scan.lastN} in ${(S.scan.lastMs / 1000).toFixed(1)} s` : ''}`,
    `Per photo: decode ${per('decode')}, faces ${per('faceDetect')} + ${per('faceEmbed')}, people ${per('personDetect')} + ${per('bodyEmbed')}`,
    `Found: ${S.instances.filter((i) => i.face).length} faces, ${S.instances.filter((i) => i.body).length} bodies, ${n} people sightings, ${S.groups.length} groups`,
    `Matching: ${(STRICT[S.settings.strict] || STRICT[2]).label}`,
    `Saved people: ${S.people.length}${S.people.length ? ` (oldest saved ${new Date(Math.min(...S.people.map((p) => p.createdAt))).toLocaleString()})` : ''}`,
    `Storage kept: ${S.persisted == null ? 'not asked' : S.persisted ? 'yes' : 'no'}`,
    `Can share files: ${navigator.canShare ? 'yes' : 'no'}`,
    `Browser: ${navigator.gpu ? 'GPU' : 'no GPU'}, JSPI ${JSPI ? 'yes' : 'no'}, isolated ${window.crossOriginIsolated ? 'yes' : 'no'}, ${navigator.hardwareConcurrency || '?'} cores${navigator.deviceMemory ? `, ${navigator.deviceMemory} GB` : ''}`,
    '',
    ...(S.log.length ? S.log : ['(no events yet)']),
  ].join('\n');
}

/* ---------------- home: two rows of friends drifting past ---------------- */
// Until you have saved a few people, the rows show a hand-drawn cast:
// "Notionists" by Zoish, CC0 1.0 (assets/avatars/CREDITS.txt).
const CAST = ['Amira', 'Youssef', 'Sarra', 'Karim', 'Ines', 'Mehdi', 'Nour', 'Hamza']
  .map((n) => ({ name: n, url: `assets/avatars/${n.toLowerCase()}.svg` }));
function renderHomePeople() {
  const real = S.people.filter((p) => p.url);
  let items = real.length >= 3
    ? real.slice(0, 10).map((p) => ({ name: p.name, url: p.url }))
    : CAST;
  while (items.length < 6) items = items.concat(items); // enough to fill a wide screen
  const chips = (list, off) => list.map((it, j) => {
    const sent = (j + off) % 3 === 1;
    const av = h('span', { class: 'av' });
    av.append(h('img', { src: it.url, alt: '', decoding: 'async' }));
    return h('span', { class: 'chip-p' + (sent ? ' sent' : '') }, av, it.name, h('i', {}, sent ? 'Sent' : 'Send'));
  });
  const rev = [...items.slice(3), ...items.slice(0, 3)].reverse();
  $('mq1').replaceChildren(...chips(items, 0), ...chips(items, 0)); // twice, so the loop has no seam
  $('mq2').replaceChildren(...chips(rev, 1), ...chips(rev, 1));
  startMarquee();
}

/**
 * Start the rows only once the font and faces are in and the real width of one set is known:
 * a row that starts early jumps when the font swaps in and every chip gets wider.
 * Distance is that measured width in px, and the speed is the same for both rows.
 */
let marqueeToken = 0;
function startMarquee() {
  const tracks = [$('mq1'), $('mq2')];
  for (const t of tracks) t.classList.remove('run');
  if (S.screen !== 'home') return; // hidden rows have no width; measured again when home shows
  const token = ++marqueeToken;
  const imgs = tracks.flatMap((t) => [...t.querySelectorAll('img')]);
  Promise.all([
    document.fonts ? document.fonts.ready : null,
    ...imgs.map((i) => (i.decode ? i.decode().catch(() => {}) : null)),
  ]).then(() => requestAnimationFrame(() => {
    if (token !== marqueeToken || S.screen !== 'home') return;
    for (const t of tracks) {
      const a = t.children[0], b = t.children[t.children.length / 2];
      const w = a && b ? b.offsetLeft - a.offsetLeft : 0;
      if (w <= 0) continue;
      t.style.setProperty('--w', `${w}px`);
      t.style.setProperty('--dur', `${(w / 26).toFixed(2)}s`); // about 26 px a second
      t.classList.add('run');
    }
  }));
}
let marqueeResize = 0;
window.addEventListener('resize', () => { clearTimeout(marqueeResize); marqueeResize = setTimeout(startMarquee, 250); });

/* ---------------- toast ---------------- */
let toastTimer = 0;
function toast(msg, actionLabel, onAction) {
  const t = $('toast');
  t.replaceChildren(msg);
  t.style.pointerEvents = 'none';
  if (actionLabel) {
    const b = h('button', { type: 'button', style: 'margin-left:14px;border:0;background:none;color:var(--toast-action);font-weight:700;padding:6px 0' }, actionLabel);
    b.addEventListener('click', () => { t.classList.remove('show'); onAction(); });
    t.append(b);
    t.style.pointerEvents = 'auto';
  }
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), actionLabel ? 4500 : 2800);
}

/* ---------------- install tip (iPhone Safari, not yet on the Home Screen) ---------------- */
(function installTip() {
  const standalone = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
  const iOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  $('install-tip').hidden = standalone || !iOS || local.get('tipDismissed', false);
  $('install-tip-x').addEventListener('click', () => {
    local.set('tipDismissed', true);
    const tip = $('install-tip');
    if (reduceMotion()) { tip.hidden = true; return; }
    tip.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(0.97)' }], { duration: 180, easing: 'ease-out' }).onfinish = () => { tip.hidden = true; };
    setTimeout(() => { tip.hidden = true; }, 260);
  });
})();

/* ---------------- wiring ---------------- */
$('pick').addEventListener('click', pickPhotos);
$('add-more').addEventListener('click', pickPhotos);

const demo = { start() { startMarquee(); }, stop() {} }; // the home rows: started (and measured) whenever home shows

/** Service worker first, so the model downloads go through it and get cached for next time. */
async function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  try {
    await navigator.serviceWorker.register('sw.js');
    if (navigator.serviceWorker.controller) return;
    await Promise.race([
      new Promise((r) => navigator.serviceWorker.addEventListener('controllerchange', r, { once: true })),
      new Promise((r) => setTimeout(r, 1500)),
    ]);
  } catch (e) { logEvent('Offline cache unavailable: ' + (e && e.message)); }
}

/** Several processor cores are only allowed on an "isolated" page, and our service worker isolates it from the second
 *  load on. So a phone that scans on its processor loads the page twice the very first time, right at the start. */
function reloadForCores() {
  // not on iPhones: with several cores the scanner froze on iOS 26.2 and took the page down on iOS 18.5
  if (WEBKIT || S.engine.mode !== 'cpu' || window.crossOriginIsolated !== false || S.picking || S.scan.running) return false;
  if (!(navigator.serviceWorker && navigator.serviceWorker.controller)) return false;
  try {
    if (sessionStorage.getItem('ab3ath:reloaded')) return false;
    sessionStorage.setItem('ab3ath:reloaded', '1');
  } catch (_) { return false; }
  location.reload();
  return true;
}

(async function boot() {
  const crash = flight.last();
  local.del('forceWasm'); // builds before 57
  S.engine.mode = await bestMode();
  if (crash) {
    logEvent(`Last time the phone closed the page (${crash.phase}, ${crash.mode} mode)`);
    if (crash.mode === S.engine.mode) stepDown('The phone closed the page', 14);
    if (crash.phase === 'scan') toast('Your phone closed the page to save memory. ab3ath now uses a lighter mode: choose the photos again.');
  }
  await registerServiceWorker();
  if (reloadForCores()) return;
  startEngine();
  await loadPeople();
  renderHomePeople();
  $('screen-home').classList.add('entering');
  setTimeout(() => $('screen-home').classList.remove('entering'), 700);
  demo.start();
})();

// exposed for testing in the browser console
window.__ab3ath = { S, regroup, renderResults, go, openPerson, shareGroup, reportText, scanFiles };
