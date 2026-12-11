'use strict';

// ---------- settings ----------
const MODEL_URL = 'https://cdn.jsdelivr.net/npm/@vladmandic/face-api@1.7.15/model';
const MAX_DIM = 1280;      // photos are shrunk to this size before face detection
const MIN_FACE = 36;       // ignore faces smaller than this (px, on the shrunk photo)
const THUMB = 200;         // photo thumbnail size
const CROP = 112;          // face crop size
const MAX_DESCS = 30;      // face samples remembered per person

// ---------- state ----------
const state = {
  photos: [],        // { id, shareFile, thumb, faceCount }
  faces: [],         // { id, photoId, desc: Float32Array, crop, size }
  people: [],        // saved in IndexedDB: { id, name, descs: Float32Array[], crop, createdAt, updatedAt }
  groups: [],        // computed by recluster()
  threshold: 0.5,
  includeNoFace: false,
  batch: 0,
  sent: {},          // groupKey -> number of photos already shared
  nextPhotoId: 1,
  nextFaceId: 1,
  busy: false,
  log: [],
  stats: {
    backend: '-', modelLoadMs: null, warmupMs: null,
    processed: 0, failed: 0, processMs: 0, lastRunPhotos: 0, lastRunMs: 0,
    persisted: null,
  },
};

const $ = (id) => document.getElementById(id);

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

function logEvent(msg) {
  const t = new Date().toLocaleTimeString();
  state.log.push(`${t}  ${msg}`);
  if (state.log.length > 60) state.log.shift();
  renderReport();
}

// ---------- IndexedDB (saved people) ----------
const db = (() => {
  let dbp = null;
  function open() {
    if (!dbp) {
      dbp = new Promise((resolve, reject) => {
        const req = indexedDB.open('ab3ath', 1);
        req.onupgradeneeded = () => req.result.createObjectStore('people', { keyPath: 'id', autoIncrement: true });
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }
    return dbp;
  }
  async function tx(mode, fn) {
    const d = await open();
    return new Promise((resolve, reject) => {
      const t = d.transaction('people', mode);
      const store = t.objectStore('people');
      const req = fn(store);
      t.oncomplete = () => resolve(req && req.result);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  }
  return {
    all: () => tx('readonly', (s) => s.getAll()),
    put: (p) => tx('readwrite', (s) => s.put(p)),
    del: (id) => tx('readwrite', (s) => s.delete(id)),
  };
})();

async function loadPeople() {
  try {
    state.people = (await db.all()) || [];
  } catch (e) {
    state.people = [];
    logEvent(`Could not read saved people: ${e && e.message}`);
  }
}

async function askPersist() {
  try {
    if (navigator.storage && navigator.storage.persist) {
      state.stats.persisted = await navigator.storage.persist();
    }
  } catch (_) { /* ignore */ }
}

// ---------- face models ----------
let modelsReady = null;

function setModelStatus(text, kind) {
  $('model-status').textContent = text;
  $('model-dot').className = 'dot' + (kind ? ' ' + kind : '');
}

async function loadModels() {
  if (typeof faceapi === 'undefined') throw new Error('Face library did not load (check your connection).');
  const t0 = performance.now();
  try {
    await faceapi.tf.setBackend('webgl');
  } catch (_) { /* falls back below */ }
  await faceapi.tf.ready();
  state.stats.backend = faceapi.tf.getBackend();
  await Promise.all([
    faceapi.nets.ssdMobilenetv1.loadFromUri(MODEL_URL),
    faceapi.nets.faceLandmark68Net.loadFromUri(MODEL_URL),
    faceapi.nets.faceRecognitionNet.loadFromUri(MODEL_URL),
  ]);
  state.stats.modelLoadMs = Math.round(performance.now() - t0);

  // The first run compiles the GPU programs for one image size. Every photo is
  // drawn onto the same fixed-size square, so this warm-up covers all of them.
  const t1 = performance.now();
  resetWork();
  await faceapi.detectAllFaces(work, detectorOptions()).withFaceLandmarks().withFaceDescriptors();
  state.stats.warmupMs = Math.round(performance.now() - t1);
}

function detectorOptions() {
  return new faceapi.SsdMobilenetv1Options({ minConfidence: 0.5, maxResults: 30 });
}

// ---------- photo processing ----------
const work = document.createElement('canvas');
work.width = MAX_DIM; work.height = MAX_DIM;
const workCtx = work.getContext('2d');

function resetWork() {
  workCtx.fillStyle = '#000';
  workCtx.fillRect(0, 0, MAX_DIM, MAX_DIM);
}

// draw the photo, scaled to fit, into the fixed square (same size every time)
function drawToWork(img) {
  resetWork();
  const w = img.naturalWidth, h0 = img.naturalHeight;
  const s = Math.min(MAX_DIM / w, MAX_DIM / h0);
  const dw = Math.round(w * s), dh = Math.round(h0 * s);
  workCtx.drawImage(img, Math.round((MAX_DIM - dw) / 2), Math.round((MAX_DIM - dh) / 2), dw, dh);
}

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => resolve({ img, url });
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('could not open image')); };
    img.src = url;
  });
}

function drawScaled(img, max, canvas) {
  const w = img.naturalWidth, h0 = img.naturalHeight;
  const s = Math.min(1, max / Math.max(w, h0));
  canvas.width = Math.max(1, Math.round(w * s));
  canvas.height = Math.max(1, Math.round(h0 * s));
  canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
  return s;
}

function cropFace(box) {
  const pad = Math.max(box.width, box.height) * 0.3;
  const size = Math.max(box.width, box.height) + pad * 2;
  const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
  const c = document.createElement('canvas');
  c.width = CROP; c.height = CROP;
  c.getContext('2d').drawImage(work, cx - size / 2, cy - size / 2, size, size, 0, 0, CROP, CROP);
  return c.toDataURL('image/jpeg', 0.8);
}

function extFor(type) {
  if (type === 'image/png') return 'png';
  if (type === 'image/heic') return 'heic';
  if (type === 'image/webp') return 'webp';
  return 'jpg';
}

async function processFile(file) {
  const id = state.nextPhotoId++;
  const type = file.type || 'image/jpeg';
  const shareFile = new File([file], `ab3ath-${String(id).padStart(3, '0')}.${extFor(type)}`, { type });
  const photo = { id, shareFile, thumb: null, faceCount: 0 };

  const { img, url } = await loadImage(file);
  try {
    // thumbnail
    const tc = document.createElement('canvas');
    drawScaled(img, THUMB, tc);
    photo.thumb = tc.toDataURL('image/jpeg', 0.7);
    // detection copy
    drawToWork(img);
  } finally {
    URL.revokeObjectURL(url);
  }

  const results = await faceapi.detectAllFaces(work, detectorOptions()).withFaceLandmarks().withFaceDescriptors();
  for (const r of results) {
    const box = r.detection.box;
    if (Math.min(box.width, box.height) < MIN_FACE) continue;
    state.faces.push({
      id: state.nextFaceId++,
      photoId: id,
      desc: r.descriptor,
      crop: cropFace(box),
      size: box.width * box.height,
    });
    photo.faceCount++;
  }
  state.photos.push(photo);
}

async function handleFiles(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length || state.busy) return;
  state.busy = true;
  $('progress').hidden = false;
  setProgress(0, files.length, 'Waiting for face models…');

  try {
    await modelsReady;
  } catch (e) {
    setProgress(0, files.length, 'Face models failed to load, so photos cannot be scanned. Reload the page and try again.');
    state.busy = false;
    return;
  }

  const t0 = performance.now();
  for (let i = 0; i < files.length; i++) {
    setProgress(i, files.length, `Looking for faces… ${i + 1} of ${files.length}`);
    await new Promise((r) => setTimeout(r, 0)); // let the screen update
    try {
      await processFile(files[i]);
      state.stats.processed++;
    } catch (e) {
      state.stats.failed++;
      logEvent(`Photo ${i + 1} failed: ${e && e.message}`);
    }
  }
  const ms = Math.round(performance.now() - t0);
  state.stats.processMs += ms;
  state.stats.lastRunPhotos = files.length;
  state.stats.lastRunMs = ms;
  logEvent(`Scanned ${files.length} photos in ${(ms / 1000).toFixed(1)} s`);
  setProgress(files.length, files.length, `Done: ${files.length} photos in ${(ms / 1000).toFixed(1)} s`);

  state.busy = false;
  recluster();
  render();
}

function setProgress(done, total, text) {
  $('progress-bar').style.width = total ? `${Math.round((done / total) * 100)}%` : '0';
  $('progress-text').textContent = text;
}

// ---------- grouping ----------
function dist(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) { const d = a[i] - b[i]; s += d * d; }
  return Math.sqrt(s);
}

function groupDist(g, desc) {
  let best = Infinity;
  if (g.centroid) best = dist(g.centroid, desc);
  for (const r of g.refs) { const d = dist(r, desc); if (d < best) best = d; }
  return best;
}

function addFace(g, f) {
  g.faces.push(f);
  g.photoIds.add(f.photoId);
  if (!g.centroid) { g.centroid = Float32Array.from(f.desc); return; }
  const n = g.faces.length;
  for (let i = 0; i < g.centroid.length; i++) g.centroid[i] += (f.desc[i] - g.centroid[i]) / n;
}

function recluster() {
  const T = state.threshold;
  // saved people are the starting groups, so known friends get their name right away
  const groups = state.people.map((p) => ({
    key: 'p' + p.id, personId: p.id, refs: p.descs || [], faces: [], photoIds: new Set(), centroid: null,
  }));
  // biggest faces first: they give the cleanest match
  const faces = [...state.faces].sort((a, b) => b.size - a.size);
  for (const f of faces) {
    let best = null, bestD = Infinity;
    for (const g of groups) {
      if (g.photoIds.has(f.photoId)) continue; // one person can't appear twice in one photo
      const d = groupDist(g, f.desc);
      if (d < bestD) { bestD = d; best = g; }
    }
    if (best && bestD < T) addFace(best, f);
    else {
      const g = { key: 'u' + f.id, personId: null, refs: [], faces: [], photoIds: new Set(), centroid: null };
      addFace(g, f);
      groups.push(g);
    }
  }
  state.groups = groups.filter((g) => g.faces.length > 0);
}

function personById(id) { return state.people.find((p) => p.id === id); }

function photosForGroup(g) {
  const ids = new Set(g.photoIds);
  if (state.includeNoFace) for (const p of state.photos) if (p.faceCount === 0) ids.add(p.id);
  return state.photos.filter((p) => ids.has(p.id));
}

// ---------- naming ----------
async function nameGroup(g, rawName) {
  const name = rawName.trim().replace(/\s+/g, ' ').slice(0, 40);
  if (!name) return;
  const samples = [...g.faces].sort((a, b) => b.size - a.size).slice(0, MAX_DESCS).map((f) => Float32Array.from(f.desc));
  let p = state.people.find((x) => x.name.toLowerCase() === name.toLowerCase());
  const now = Date.now();
  if (p) {
    p.descs = [...samples, ...(p.descs || [])].slice(0, MAX_DESCS);
    p.updatedAt = now;
  } else {
    p = { name, descs: samples, crop: g.faces[0].crop, createdAt: now, updatedAt: now };
  }
  try {
    const id = await db.put(p);
    if (p.id == null) p.id = id;
  } catch (e) {
    logEvent(`Could not save ${name}: ${e && e.message}`);
    return;
  }
  await loadPeople();
  await askPersist();
  logEvent(`Saved "${name}"`);
  // keep "already sent" progress when an unnamed group becomes a named one
  if (state.sent[g.key] && !state.sent['p' + p.id]) state.sent['p' + p.id] = state.sent[g.key];
  recluster();
  render();
}

async function forgetPerson(p) {
  if (!confirm(`Forget ${p.name}? Their face will need tagging again.`)) return;
  try { await db.del(p.id); } catch (e) { logEvent(`Could not forget: ${e && e.message}`); }
  await loadPeople();
  logEvent(`Forgot "${p.name}"`);
  recluster();
  render();
}

// ---------- sending ----------
async function sendGroup(g, label, statusEl, btn) {
  const all = photosForGroup(g);
  const done = state.sent[g.key] || 0;
  const size = state.batch > 0 ? state.batch : all.length;
  const start = done >= all.length ? 0 : done;  // after finishing, tapping again resends from the top
  const slice = all.slice(start, start + size);
  const files = slice.map((p) => p.shareFile);

  if (!navigator.share || !navigator.canShare) {
    statusEl.className = 'err-note';
    statusEl.textContent = 'This browser cannot share files. Open the page in Safari on your iPhone.';
    logEvent('Share: not supported in this browser');
    return;
  }
  if (!navigator.canShare({ files })) {
    statusEl.className = 'err-note';
    statusEl.textContent = `This phone refused to share ${files.length} files at once. Try a smaller "photos per share" setting.`;
    logEvent(`Share: canShare=false for ${files.length} files`);
    return;
  }

  const t0 = performance.now();
  btn.disabled = true;
  try {
    // files only, no text: WhatsApp drops the photos if text is attached
    await navigator.share({ files });
    const end = start + slice.length;
    state.sent[g.key] = end;
    logEvent(`Share OK: ${label}, photos ${start + 1}-${end} of ${all.length} (${Math.round(performance.now() - t0)} ms)`);
  } catch (e) {
    if (e && e.name === 'AbortError') {
      logEvent(`Share cancelled: ${label} (${files.length} photos)`);
    } else {
      statusEl.className = 'err-note';
      statusEl.textContent = `Share failed: ${e && e.name} ${e && e.message}`;
      logEvent(`Share failed: ${label}, ${files.length} photos: ${e && e.name} ${e && e.message}`);
      btn.disabled = false;
      return;
    }
  }
  btn.disabled = false;
  render();
}

// ---------- rendering ----------
function sendButton(g, label) {
  const all = photosForGroup(g);
  const done = state.sent[g.key] || 0;
  const size = state.batch > 0 ? state.batch : all.length;
  let text;
  if (done >= all.length) text = `Sent. Send again`;
  else if (size >= all.length) text = `Send ${all.length} photo${all.length === 1 ? '' : 's'}`;
  else text = `Send photos ${done + 1}-${Math.min(done + size, all.length)} of ${all.length}`;

  const status = h('div', { class: 'sent-note' });
  if (done > 0) status.textContent = done >= all.length ? `All ${all.length} shared` : `${done} of ${all.length} shared`;
  const btn = h('button', { class: 'btn ' + (done >= all.length ? '' : 'primary'), type: 'button' }, text);
  btn.addEventListener('click', () => sendGroup(g, label, status, btn));
  return [btn, status];
}

function photoGrid(g) {
  const d = h('details', {}, h('summary', {}, 'Check the photos'));
  let filled = false;
  d.addEventListener('toggle', () => {
    if (!d.open || filled) return;
    filled = true;
    const grid = h('div', { class: 'grid' });
    for (const p of photosForGroup(g)) grid.append(h('img', { src: p.thumb, alt: '', loading: 'lazy' }));
    const strip = h('div', { class: 'faces-strip' });
    for (const f of g.faces.slice(0, 24)) strip.append(h('img', { src: f.crop, alt: '' }));
    d.append(h('div', { class: 'muted', style: 'font-size:13px;margin-top:6px' }, 'Faces matched:'), strip, grid);
  });
  return d;
}

function personCard(g) {
  const person = g.personId != null ? personById(g.personId) : null;
  const count = g.photoIds.size;
  const label = person ? person.name : `Unknown (${count})`;
  const crop = g.faces[0].crop;

  let top;
  if (person) {
    top = h('div', {},
      h('div', { class: 'name' }, person.name),
      h('div', { class: 'meta' }, `In ${count} photo${count === 1 ? '' : 's'}`));
  } else {
    const input = h('input', { type: 'text', placeholder: "Who's this?", autocomplete: 'off', autocapitalize: 'words', enterkeyhint: 'done', list: 'known-names' });
    const form = h('form', {}, input, h('button', { class: 'btn small', type: 'submit' }, 'Save'));
    form.addEventListener('submit', (e) => { e.preventDefault(); input.blur(); nameGroup(g, input.value); });
    top = h('div', {},
      h('div', { class: 'meta' }, `In ${count} photo${count === 1 ? '' : 's'}`),
      form);
  }

  return h('div', { class: 'card person' },
    h('img', { class: 'face', src: crop, alt: '' }),
    top,
    h('div', { class: 'actions' }, sendButton(g, label), photoGrid(g)));
}

function render() {
  const has = state.photos.length > 0;
  $('results').hidden = !has;

  // name suggestions for the "who's this" fields
  let dl = $('known-names');
  if (!dl) { dl = h('datalist', { id: 'known-names' }); document.body.append(dl); }
  dl.replaceChildren(...state.people.map((p) => h('option', { value: p.name })));

  if (has) {
    const named = state.groups.filter((g) => g.personId != null).sort((a, b) => b.photoIds.size - a.photoIds.size);
    const unnamed = state.groups.filter((g) => g.personId == null).sort((a, b) => b.photoIds.size - a.photoIds.size);
    const main = [...named, ...unnamed.filter((g) => g.photoIds.size > 1)];
    const rare = unnamed.filter((g) => g.photoIds.size <= 1);

    $('people-title').textContent = main.length ? `People (${main.length})` : 'People';
    $('people').replaceChildren(...(main.length ? main.map(personCard)
      : [h('p', { class: 'muted' }, rare.length ? 'Nobody appears in more than one photo. See "Others" below.' : 'No faces found in these photos.')]));

    $('others-wrap').hidden = rare.length === 0;
    $('others-summary').textContent = `Others: ${rare.length} face${rare.length === 1 ? '' : 's'} seen in only one photo`;
    $('others').replaceChildren(...rare.map(personCard));

    const noFace = state.photos.filter((p) => p.faceCount === 0).length;
    $('noface-note').textContent = `${state.photos.length} photos scanned. ${noFace} had no faces${noFace ? (state.includeNoFace ? ' and will go to everyone.' : ' and are not sent.') : '.'}`;
  }

  renderSaved();
  renderReport();
}

function ago(ts) {
  if (!ts) return '?';
  const m = Math.round((Date.now() - ts) / 60000);
  if (m < 60) return `${m} min ago`;
  const hrs = Math.round(m / 60);
  if (hrs < 48) return `${hrs} h ago`;
  return `${Math.round(hrs / 24)} days ago`;
}

function renderSaved() {
  const box = $('saved-list');
  if (!state.people.length) {
    box.replaceChildren(h('span', { class: 'muted' }, 'Nobody saved yet. Name a face and it will be remembered next time.'));
    return;
  }
  box.replaceChildren(...state.people.map((p) => {
    const btn = h('button', { class: 'btn small', type: 'button' }, 'Forget');
    btn.addEventListener('click', () => forgetPerson(p));
    return h('div', { class: 'saved-item' },
      h('img', { src: p.crop, alt: '' }),
      h('div', { class: 'grow' },
        h('div', {}, p.name),
        h('div', { class: 'muted', style: 'font-size:13px' }, `Saved ${ago(p.createdAt)}`)),
      btn);
  }));
}

function isStandalone() {
  return window.navigator.standalone === true || window.matchMedia('(display-mode: standalone)').matches;
}

function reportText() {
  const s = state.stats;
  const avg = s.processed ? Math.round(s.processMs / s.processed) : null;
  const oldest = state.people.length ? Math.min(...state.people.map((p) => p.createdAt || Date.now())) : null;
  let mem = '-';
  try { if (typeof faceapi !== 'undefined') mem = `${faceapi.tf.memory().numTensors} tensors`; } catch (_) { /* ignore */ }
  const lines = [
    `Device: ${navigator.userAgent}`,
    `Opened from Home Screen: ${isStandalone() ? 'yes' : 'no'}`,
    `Can share files: ${navigator.canShare ? 'yes' : 'no'}`,
    `Face engine: ${s.backend}`,
    `Model load: ${s.modelLoadMs != null ? s.modelLoadMs + ' ms' : '-'}`,
    `Warm-up: ${s.warmupMs != null ? s.warmupMs + ' ms' : '-'}`,
    `Photos scanned: ${s.processed} (failed: ${s.failed})`,
    `Last batch: ${s.lastRunPhotos} photos in ${(s.lastRunMs / 1000).toFixed(1)} s`,
    `Average per photo: ${avg != null ? avg + ' ms' : '-'}`,
    `Faces found: ${state.faces.length}, groups: ${state.groups.length}`,
    `Strictness: ${state.threshold.toFixed(2)}`,
    `Saved people: ${state.people.length}${oldest ? ` (oldest saved ${ago(oldest)})` : ''}`,
    `Storage persistent: ${s.persisted == null ? 'not asked yet' : s.persisted ? 'yes' : 'no'}`,
    `Memory: ${mem}`,
    '',
    'Events:',
    ...(state.log.length ? state.log : ['(none yet)']),
  ];
  return lines.join('\n');
}

function renderReport() { $('report').textContent = reportText(); }

// ---------- wiring ----------
function init() {
  $('install-hint').hidden = isStandalone();

  $('picker').addEventListener('change', (e) => {
    const files = e.target.files;
    handleFiles(files).finally(() => { e.target.value = ''; });
  });

  $('threshold').addEventListener('input', (e) => {
    state.threshold = parseFloat(e.target.value);
    recluster();
    render();
  });
  $('include-noface').addEventListener('change', (e) => { state.includeNoFace = e.target.checked; state.sent = {}; render(); });
  $('batch').addEventListener('change', (e) => { state.batch = parseInt(e.target.value, 10) || 0; state.sent = {}; render(); });

  $('reset').addEventListener('click', () => {
    state.photos = []; state.faces = []; state.groups = []; state.sent = {};
    $('progress').hidden = true;
    logEvent('Started over');
    render();
  });

  $('copy-report').addEventListener('click', async () => {
    const btn = $('copy-report');
    try {
      await navigator.clipboard.writeText(reportText());
      btn.textContent = 'Copied';
    } catch (_) {
      btn.textContent = 'Copy failed: select the text instead';
    }
    setTimeout(() => { btn.textContent = 'Copy report'; }, 2000);
  });

  modelsReady = loadModels();
  modelsReady.then(() => {
    setModelStatus(`Face models ready (${(state.stats.modelLoadMs / 1000).toFixed(1)} s load)`, 'ok');
    logEvent(`Models loaded in ${state.stats.modelLoadMs} ms, warm-up ${state.stats.warmupMs} ms, engine ${state.stats.backend}`);
  }).catch((e) => {
    setModelStatus(`Face models failed to load: ${e && e.message}`, 'err');
    logEvent(`Model load failed: ${e && e.message}`);
  });

  loadPeople().then(() => { recluster(); render(); });
  render();
}

init();
