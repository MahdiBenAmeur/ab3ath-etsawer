import { groupPeople, PROFILES } from './engine/group.js?v=86';
import { Scanner, WEBKIT } from './engine/scanner.js?v=86';

/* ============================================================
   ab3ath: pick photos, find who is in them, send each friend theirs.
   Everything runs on the phone. engine/scanner.js decides how, engine/worker.js does the heavy lifting.
   ============================================================ */

const BUILD = '86';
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
  engine: null,          // the scanner (engine/scanner.js)
  photos: [],            // { id, file, shareFile, thumbUrl, count, error }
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
  // v3: 30 photos per share, the most WhatsApp takes on an iPhone (see perShare). Before, all at once was what everybody had
  settings: (({ v, ...saved }) => ({ strict: 2, ...saved, batch: v >= 3 ? saved.batch : 30, noFace: v >= 2 ? saved.noFace !== false : true }))(local.get('settings', {})),
  scan: { running: false, total: 0, done: 0, startIndex: 0, t0: 0, stage: {} },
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
  if (S.engine.state !== 'ready' || S.engine.stats.model !== S.faceModel) return;
  for (const p of S.people) if (!p.descs.length && p.avatar && !relearning.has(p.id) && S.engine.learn(p.id, p.avatar)) relearning.add(p.id);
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

/* ---------------- engine ---------------- */
const TEST = new URLSearchParams(location.search); // for the device tests: ?mode=cpu, ?lanes=2, ?runtime=asyncify, ?face=r50
S.engine = new Scanner({
  version: BUILD, store: local, log: logEvent,
  test: { mode: TEST.get('mode'), lanes: Number(TEST.get('lanes')), runtime: TEST.get('runtime'), face: TEST.get('face') },
  on: {
    state: renderEngine,
    ready: syncModel,
    settled: startServiceWorker,
    photo: onPhoto,
    another: (p) => Night.another(p),
    rescan,
    finished: finishScan,
    avatar: onAvatarFace,
    giveUp() {
      toast(S.instances.length ? 'The scanner keeps stopping on this phone. These are the photos it could check.' : 'The scanner could not start on this phone.');
      dropUnscanned();
    },
  },
});

/** Names and matching use the face model this batch was read with, or else the scanner's. */
function syncModel() {
  const model = S.engine.model || (S.engine.stats && S.engine.stats.model);
  if (!model) return;
  if (model === S.faceModel) { relearnPeople(); return; }
  S.faceModel = model;
  local.set('faceModel', model);
  loadPeople().then(relearnPeople);
}

const NO_CONNECTION = 'No connection. It continues when you are back online.';
function renderEngine() {
  const line = $('engine-line'), text = $('engine-text');
  line.dataset.state = S.engine.state;
  const arc = line.querySelector('.arc');
  if (S.engine.state === 'loading') {
    arc.style.setProperty('--off', String(100 - Math.max(4, S.engine.pct * 0.9)));
    text.textContent = S.engine.offline ? NO_CONNECTION : S.engine.pct < 100 ? `Getting ready  ${S.engine.pct}%` : 'Almost ready';
  } else if (S.engine.state === 'ready') {
    arc.style.setProperty('--off', '0');
    text.textContent = 'Ready. Nothing leaves your phone.';
  } else {
    arc.style.setProperty('--off', '100');
    text.textContent = S.engine.offline ? NO_CONNECTION
      : WEBKIT ? 'ab3ath could not start here. Update iOS and try again.' : 'ab3ath could not start here. Update Chrome, then open it there.';
  }
  if (S.scan.running) { renderScanTitle(); updateScanCount(); }
}

/* ---------------- screens ---------------- */
function go(screen, atOnce = reduceMotion()) {
  if (S.screen === screen) return;
  const from = $('screen-' + S.screen);
  const to = $('screen-' + screen);
  const swap = () => {
    from.hidden = true;
    from.classList.remove('leaving');
    to.hidden = false;
    S.screen = screen;
    if (screen === 'home') { pickHint(); demo.start(); S.engine.wake(); }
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
  if (atOnce) return swap();
  let swapped = false;
  const once = () => { if (!swapped) { swapped = true; swap(); } };
  from.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 120, easing: 'ease-out' }).onfinish = once;
  setTimeout(once, 180); // never wait on an animation that a busy or hidden page may not run
}

/* ---------------- a browser that cannot send ---------------- */
/** Firefox on Android and the browsers inside other apps (Instagram, TikTok) cannot hand photos to WhatsApp. People have to hear
 *  that before they sort a whole night, and one tap has to be enough to go on in a browser that can. */
const CAN_SEND = (() => { try { return navigator.canShare({ files: [new File(['.'], 'photo.jpg', { type: 'image/jpeg' })] }); } catch (_) { return false; } })();
/** The most photos one share can carry. Chrome and its relatives refuse more than 10 files, and all they say is "Permission denied"
 *  (MAX_SHARED_FILE_COUNT in Chromium's ShareServiceImpl.java). iPhones have no such limit, but WhatsApp does: it takes 30 from
 *  another app (https://faq.whatsapp.com/425247423114725), and iPhones leave an app out of the list when there is too much for it. */
let shareMost = local.get('shareMost', 0) || (/Android|Chrom(e|ium)\//.test(navigator.userAgent) ? 10 : Infinity);
const perShare = () => Math.min(S.settings.batch || Infinity, shareMost);
/** ...nor more than 50 MB together (kMaxSharedFileBytes in Chromium's navigator_share.cc), though its canShare says yes. */
const SHARE_BYTES = /Android|Chrom(e|ium)\//.test(navigator.userAgent) ? 50 * 1048576 : Infinity;
/** The ones of these photos that go in the next share, in their order. One too big for any share goes last, alone. */
function carry(photos) {
  const some = [], most = perShare();
  let room = SHARE_BYTES;
  for (const p of photos) {
    if (some.length >= most) break;
    const size = p.shareFile ? p.shareFile.size : 2 * p.file.size; // (no copy yet: a JPEG is about twice its HEIC)
    if (size <= room) { some.push(p); room -= size; }
  }
  return some.length ? some : photos.slice(0, 1);
}
const ELSEWHERE = CAN_SEND || !/Android/.test(navigator.userAgent) ? null : /; wv\)/.test(navigator.userAgent) ? 'your browser' : 'Chrome';
function openElsewhere() { // https://developer.chrome.com/docs/android/intents
  const chrome = ELSEWHERE === 'Chrome';
  const app = chrome ? `package=com.android.chrome;S.browser_fallback_url=${encodeURIComponent('https://play.google.com/store/apps/details?id=com.android.chrome')};` : '';
  const link = `intent://${location.host}${location.pathname}#Intent;scheme=${location.protocol.slice(0, -1)};action=android.intent.action.VIEW;category=android.intent.category.BROWSABLE;${app}end`;
  // An app that does not know such links would show an error instead of ab3ath. In a frame nobody sees, nothing happens then
  if (chrome) location.href = link; else { const f = h('iframe', { src: link, hidden: '' }); document.body.append(f); setTimeout(() => f.remove(), 3000); }
  setTimeout(() => { if (!document.hidden) toast(`Did not open? Open the menu of this ${chrome ? 'browser' : 'app'}, then ${chrome ? 'Share, then Chrome' : 'Open in browser'}.`); }, 2500);
}

/* ---------------- the night stays on the phone ---------------- */
/* Phones close pages without asking when another app needs the memory, most often while their person is in WhatsApp. Then every photo
 * would have to be chosen again, with the wait for Safari. So engine/keep.js keeps a copy of the photos, what was found in them and
 * what was done with them, for a day at most. ab3ath goes on by itself in the same tab, and in a new one when somebody comes back
 * within the hour and has photos left to send. Otherwise the first screen offers it. */
/* On Android there is one more reason. A photo from its photo picker is a copy the phone makes and, when it is busy, makes again; the
 * new one is younger, and Chrome refuses to read a file that changed since it was chosen. So photos went missing in the middle of a scan
 * or could not be sent (Android 14, Chromium 162, photos of 12 MB). There ab3ath goes on with its own copy as soon as it has one. */
const OWN_COPY = /Android/.test(navigator.userAgent);
const Night = {
  id: '', found: null, worker: null, off: false, timer: 0, asked: 0, waiting: new Map(),
  hoping: new Map(), // photos the scanner could not open, until their copy is there
  slowest: 0, since: 0, // our own copies: how long reading took, and when it began
  heard: 0, // when the copier last said how a photo begins
  falls: 0, // how often in a row the phone closed the page in the middle of this night's work
  /** The night of this tab. It is still known after the phone closed the page. */
  get mine() { try { return sessionStorage.getItem('ab3ath:night') || ''; } catch (_) { return ''; } },
  set mine(id) { try { if (id) sessionStorage.setItem('ab3ath:night', id); else sessionStorage.removeItem('ab3ath:night'); } catch (_) { /* no storage */ } },

  tell(m) {
    if (this.off) return;
    if (!this.worker) {
      this.worker = new Worker('engine/keep.js?v=' + BUILD);
      this.worker.onmessage = ({ data: a }) => {
        if (a.off) this.stop(a.off);
        if (a.full) logEvent('No more photos are kept: ' + a.full);
        const p = a.copied && a.night === this.id && S.photos.find((x) => x.id === a.copied);
        if (p) p.shareFile = forSending(p.id, a.file, 'image/jpeg'); // the one on disk: the one in memory can go
        if (a.head) { this.heard = performance.now(); const p = S.photos.find((x) => x.id === a.head); if (p) begins(p, a.bytes.buffer); }
        if (a.kept && a.night === this.id) this.has(a.kept, a.file, a.read);
        this.answer(a.ask, a);
      };
      this.worker.onerror = (e) => { if (e.preventDefault) e.preventDefault(); this.stop((e && e.message) || 'it stopped'); };
    }
    this.worker.postMessage(m);
  },
  /** No answer is a no. */
  ask(m) {
    if (this.off) return Promise.resolve({});
    const ask = ++this.asked;
    return new Promise((done) => { this.waiting.set(ask, done); setTimeout(() => this.answer(ask, {}), 10000); this.tell({ ...m, ask }); });
  },
  answer(ask, a) { const done = this.waiting.get(ask); this.waiting.delete(ask); if (done) done(a); },
  /** This photo is on disk: from now on that is the one to scan and to send. */
  has(id, file, read = 0) {
    const p = S.photos.find((x) => x.id === id), hope = this.hoping.get(id);
    if (p && file) {
      if (p.shareFile && p.shareFile.size === p.file.size) p.shareFile = forSending(id, file, p.file.type || 'image/jpeg'); // (not when it is a JPEG copy)
      p.file = new File([file], p.file.name, { type: p.file.type });
    }
    if (p) { p.settled = true; p.ours = !!file; }
    if (p && !file) logEvent(`Photo ${id}: no copy of our own${read ? `, it could not be read after ${read} ms` : ''}`);
    this.slowest = Math.max(this.slowest, read);
    if (this.slowest && S.photos.every((x) => x.settled)) { logEvent(`Our own copies: all photos read after ${this.slowest} ms, on disk after ${Date.now() - this.since} ms`); this.slowest = 0; }
    this.hoping.delete(id);
    if (hope) hope(!!(p && file));
  },
  /** The scanner cannot open this photo. A promise if another file of it may still come: true when it is there. */
  another(p) {
    if (!OWN_COPY || this.off || !this.id || p.settled) return null;
    return new Promise((done) => { this.hoping.set(p.id, done); setTimeout(() => { if (this.hoping.get(p.id) === done) this.has(p.id, null); }, 60000); });
  },
  stop(why) {
    this.off = true;
    for (const hope of this.hoping.values()) hope(false);
    this.hoping.clear();
    this.id = this.mine = '';
    local.set('kept', 1); // the next visit tidies up
    logEvent('Photos are not kept: ' + why);
    for (const ask of [...this.waiting.keys()]) this.answer(ask, {});
  },

  /** These are on the screen now: keep them. */
  add(photos) {
    if (this.off) return;
    if (!this.id) {
      this.id = this.mine = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      this.falls = 0;
      this.tell({ open: this.id, bytes: photos.reduce((s, p) => s + p.file.size, 0) });
    }
    this.write(); // the list first, then the photos
    if (!this.slowest) this.since = Date.now();
    for (const p of photos) this.tell({ photo: p.id, file: p.file, back: OWN_COPY });
  },
  note(note) { if (this.id) this.tell({ note }); },
  /** When somebody was last here with photos left to send. (1: there are photos, but everybody has theirs) */
  touch() { if (this.id) local.set('kept', S.groups.length && !S.scan.running && mainGroups().every((g) => sendState(g).done) ? 1 : Date.now()); },
  /** Something changed. */
  save() { if (this.id && !this.timer) this.timer = setTimeout(() => this.write(), 500); },
  write() {
    clearTimeout(this.timer); this.timer = 0;
    this.touch();
    const lists = (map) => [...map].map(([k, set]) => [k, [...set]]);
    this.note({ rest: { falls: this.falls, nextPhoto: S.nextPhoto, nextInst: S.nextInst, photos: S.photos.map((p) => [p.id, p.file.name, p.file.type, p.error]),
      names: [...S.names], merges: S.merges, hidden: [...S.hidden], excluded: lists(S.excluded), sent: lists(S.sent) } });
  },
  /** New photos, or "start over": nothing of it stays. */
  drop() {
    clearTimeout(this.timer); this.timer = 0;
    if (this.id) this.tell({ drop: true });
    if (this.found) this.tell({ remove: this.found.id });
    this.id = this.mine = ''; this.found = null;
    local.del('kept');
    this.offer(false);
  },

  /** At the start: the night to go on with, if there is one. (The head of index.html knows this rule too) */
  start() { return this.mine ? this.ask({ load: this.mine }) : Date.now() - local.get('kept', 0) < 36e5 ? this.ask({ find: true, load: true }) : null; },
  /** crash: the phone closed the page in the middle of work. */
  async back(asked, crash) {
    const { night } = await asked, here = !!this.mine;
    if (!night || !night.photos.length) { this.mine = ''; if (night) this.tell({ drop: true }); return false; }
    this.falls = night.rest.falls + (crash ? 1 : 0);
    if (crash && this.falls > 3) { // not again and again. The person can still ask for it
      this.found = { id: night.id, photos: night.photos.length, night, why: 'Your phone closed the page to save memory. ' };
      this.mine = '';
      return false;
    }
    await this.show(night);
    const lost = night.rest.photos.length - night.photos.length;
    logEvent(`Back with ${night.photos.length} photos${lost ? `, ${lost} were not kept` : ''}`);
    if (lost) toast(`Your phone closed the page. ${plural(lost, 'photo was', 'photos were')} not kept: add ${lost === 1 ? 'it' : 'them'} again.`);
    else if (crash) toast(crash.phase === 'copy' ? 'Your phone closed the page to save memory. Your photos are still here.' : 'Your phone closed the page to save memory. ab3ath goes on in a lighter mode.');
    else if (!here) toast('Your photos are still here.');
    return true;
  },
  /** One from another tab, or from before the browser was closed: the first screen offers it. */
  async look() {
    if (!this.found) {
      const { found, taken } = await this.ask({ find: true });
      if (this.id) return; // photos were chosen in the meantime
      this.found = found || null;
      if (!found && !taken) local.del('kept');
    }
    if (!this.found) return;
    $('kept-text').textContent = `${this.found.why || ''}Your ${plural(this.found.photos, 'photo is', 'photos are')} still here.`;
    this.offer(true);
  },
  offer(on) { $('kept').hidden = !on; $('screen-home').classList.toggle('offers', on); },
  async goOn() {
    const { id, night = (await this.ask({ load: id })).night } = this.found || {};
    this.offer(false);
    this.found = null;
    if (night && night.photos.length && !this.id) await this.show(night); else if (id) toast('These photos are gone. Choose them again.');
  },
  async show({ id, rest, model, photos }) {
    this.id = this.mine = id;
    resetPhotos();
    S.nextPhoto = rest.nextPhoto; S.nextInst = rest.nextInst;
    S.names = new Map(rest.names); S.merges = rest.merges; S.hidden = new Set(rest.hidden);
    S.excluded = new Map(rest.excluded.map(([k, list]) => [k, new Set(list)])); S.sent = new Map(rest.sent.map(([k, list]) => [k, new Set(list)]));
    for (const { id: n, file, copy, error, seen } of photos) {
      const p = asPhoto(n, file);
      p.settled = p.ours = true; // it comes from there
      if (copy) p.shareFile = forSending(n, copy, 'image/jpeg');
      p.error = error;
      if (seen) {
        p.thumbUrl = URL.createObjectURL(seen.thumb); p.count = seen.people.length;
        for (const { avatar, ...it } of seen.people) { S.instances.push({ ...it, photoId: n, avatarUrl: URL.createObjectURL(avatar) }); S.nextInst = Math.max(S.nextInst, it.id + 1); }
      }
      S.photos.push(p);
    }
    if (model) { S.faceModel = model; local.set('faceModel', model); }
    await loadPeople();
    const left = S.photos.filter((p) => !p.thumbUrl && !p.error);
    S.engine.resume(S.photos.filter((p) => p.thumbUrl || p.error), model);
    this.write();
    if (left.length) { // the phone closed the page in the middle of the scan
      startScan(left, S.photos.length - left.length);
      $('scan-grid').prepend(...S.photos.filter((p) => p.thumbUrl).map((p) => h('div', { class: 't' }, h('img', { src: p.thumbUrl, alt: '' }))));
      for (const it of S.instances) if (it.face) addLive(it);
      return;
    }
    inPhotoOrder();
    regroup();
    renderResults(true);
    go('results', true);
    Copies.next();
  },
};
document.addEventListener('visibilitychange', () => { if (document.hidden) { if (Night.timer) Night.write(); else Night.touch(); } });
window.addEventListener('pageshow', (e) => { if (e.persisted && Night.id) Night.tell({ again: true }); });
$('go-on').addEventListener('click', () => Night.goOn());
$('kept-x').addEventListener('click', () => Night.drop());

/* ---------------- picking and scanning ---------------- */
function pickPhotos() {
  S.engine.wake();
  if (!S.scan.running) S.engine.flight.set('pick');
  $('picker').click();
}
function donePicking() { const f = S.engine.flight; if (f.note && f.note.phase === 'pick') f.clear(); }

$('picker').addEventListener('cancel', donePicking);
$('picker').addEventListener('change', (e) => {
  const files = Array.from(e.target.files || []);
  e.target.value = '';
  donePicking();
  if (!files.length) return;
  tookPhotos(files);
  scanFiles(files);
});

/* Safari turns every photo into a JPEG, one at a time, and the page hears nothing before the last one is done. Only the person can
 * switch that off, in the photo picker (iOS 17 or later): Options, then Current. Since iOS 26, Options are behind the ••• button. */
const IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
/** Safari stopped telling the iOS version after 18, but not its own, which is the same number. */
const iosVersion = Math.max(...['Version/', ' OS '].map((w) => parseInt(navigator.userAgent.split(w)[1], 10) || 0));
/** What the picker calls these two in the phone's language, from the iPhone's own texts (lab/words.py). */
const PICKER_WORDS = {
  ar: 'الخيارات|الحالي', bg: 'Опции|Настоящ', bn: 'অপশন|বর্তমান', ca: 'Opcions|Actual', cs: 'Volby|Aktuální',
  da: 'Indstillinger|Aktuelt', de: 'Optionen|Aktuell', el: 'Επιλογές|Τρέχουσα', es: 'Opciones|Actual', fi: 'Valinnat|Nykyinen',
  fr: 'Options|Actuel', gu: 'વિકલ્પ|વર્તમાન', he: 'אפשרויות|נוכחי', hi: 'विकल्प|वर्तमान', hr: 'Opcije|Trenutačni',
  hu: 'Beállítások|Aktuális', id: 'Pilihan|Saat Ini', it: 'Opzioni|Attuale', ja: 'オプション|現在のフォーマット', kk: 'Опциялар|Ағымдағы',
  kn: 'ಆಯ್ಕೆಗಳು|ಪ್ರಸ್ತುತ', ko: '옵션|현재', lt: 'Parinktys|Dabartinis', ml: 'ഓപ്ഷനുകൾ|നിലവിലുള്ളത്', mr: 'पर्याय|सध्याचे',
  ms: 'Pilihan|Semasa', nl: 'Opties|Huidig', nb: 'Valg|Nåværende', or: 'ବିକଳ୍ପଗୁଡ଼ିକ|ସାମ୍ପ୍ରତିକ', pa: 'ਵਿਕਲਪ|ਮੌਜੂਦਾ',
  pl: 'Opcje|Bieżący', pt: 'Opções|Atual', ro: 'Opțiuni|Actual', ru: 'Параметры|Текущий', sk: 'Možnosti|Aktuálny',
  sl: 'Možnosti|Trenutna', sv: 'Alternativ|Aktuellt', ta: 'விருப்பங்கள்|தற்போதையது', te: 'ఎంపికలు|ప్రస్తుతం',
  th: 'ตัวเลือก|ปัจจุบัน', tr: 'Seçenekler|Şu Anki', uk: 'Опції|Поточний', ur: 'اختیارات|موجودہ', vi: 'Tùy chọn|Hiện tại',
  zh: '选项|当前', zht: '選項|目前',
};
const [OPTIONS, CURRENT] = (PICKER_WORDS[/^zh.*(TW|HK|MO|Hant)/.test(navigator.language) ? 'zht' : navigator.language.slice(0, 2)] || 'Options|Current').split('|');
function pickHint() {
  if (!CAN_SEND && (ELSEWHERE || IOS)) {
    const anyway = h('button', { type: 'button', class: 'link' }, 'Choose photos anyway');
    anyway.addEventListener('click', pickPhotos);
    if (ELSEWHERE) { $('pick').textContent = `Open in ${ELSEWHERE}`; $('engine-line').hidden = true; }
    $('pick-hint').hidden = false;
    $('pick-hint').replaceChildren('This browser cannot send photos. ', ELSEWHERE ? anyway : 'Open ab3ath in Safari.');
    return;
  }
  $('pick-hint').hidden = !(IOS && iosVersion >= 17) || local.get('asTheyAre', false);
  if ($('pick-hint').hidden) return;
  const how = h('button', { type: 'button', class: 'link' }, 'Make choosing photos much faster');
  how.addEventListener('click', () => { fasterSteps(false); openSheet('sheet-faster'); });
  $('pick-hint').replaceChildren(how);
}
/** The taps in this iPhone's photo picker. later: the photos of tonight are here already. */
function fasterSteps(later) {
  const b = (t) => h('b', { dir: 'auto' }, t), first = later ? 'Next time, choose photos, then tap ' : 'Choose photos below, then tap ';
  $('fa-pick').textContent = later ? 'Got it' : 'Choose photos';
  // The button is a different one in every generation: ••• (26), two small switches (18), the word itself (17). Where it is has to
  // be said, people looked for it on this page. In languages written from the right it is on the other side.
  const rtl = /^(ar|he|ur)/.test(navigator.language), at = (side) => `at the bottom ${rtl ? { left: 'right', right: 'left' }[side] : side}`;
  const key = (name, svg) => { const s = h('span', { class: 'key', role: 'img', 'aria-label': name }); s.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${svg}</svg>`; return s; };
  const dots = () => key('the button with three dots', '<g fill="currentColor"><circle cx="5.5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="18.5" cy="12" r="2"/></g>');
  const switches = () => key('the button with two switches', '<g fill="none" stroke="currentColor" stroke-width="1.8"><rect x="4" y="4.5" width="16" height="6.6" rx="3.3"/><rect x="4" y="13.9" width="16" height="6.6" rx="3.3"/></g><g fill="currentColor"><circle cx="7.3" cy="7.8" r="1.9"/><circle cx="16.7" cy="17.2" r="1.9"/></g>');
  const steps = [
    ...(iosVersion >= 26 ? [[first, dots(), ` ${at('left')}`], ['Tap ', b(OPTIONS)]]
      : iosVersion === 18 ? [[first, switches(), ` ${at('right')}`]]
      : [[first, b(OPTIONS), ` ${at('left')}`]]),
    ['Scroll to the last list and tap ', b(CURRENT)],
    ['Close it at the top and pick your photos'],
  ];
  $('fa-steps').replaceChildren(...steps.map((s) => h('li', {}, h('span', {}, ...s))));
}
$('fa-pick').addEventListener('click', () => { closeSheet('sheet-faster'); if (S.screen === 'home') pickPhotos(); });
/** Somebody may just have waited half a minute for Safari: while the scan runs is the moment to say that it can be quicker. Until
 *  they looked at it once. (Whether Safari converted these cannot be seen: a photo keeps its date, and a JPEG is a JPEG) */
function slowPick(files) {
  const say = IOS && iosVersion >= 17 && files.length >= 20 && files.every((f) => f.type === 'image/jpeg') && !local.get('asTheyAre', false) && !local.get('toldFaster', false);
  if (!say) { $('scan-line').textContent = 'Everything stays on your phone'; return; }
  const how = h('button', { type: 'button', class: 'link' }, 'Long wait? Make it much faster next time');
  how.addEventListener('click', () => { local.set('toldFaster', true); fasterSteps(true); openSheet('sheet-faster'); });
  $('scan-line').replaceChildren(how);
}
/** What came out of the picker, for the report. */
function tookPhotos(files) {
  const kinds = {};
  for (const f of files) { const k = isHeic(f) ? 'HEIC' : (f.type || 'unknown').replace('image/', '').toUpperCase(); kinds[k] = (kinds[k] || 0) + 1; }
  logEvent(`${files.length} photos from the picker: ${Object.entries(kinds).map(([k, n]) => `${n} ${k}`).join(', ')}, ${Math.round(files.reduce((s, f) => s + f.size, 0) / 1e6)} MB`);
  if (IOS && kinds.HEIC) local.set('asTheyAre', true); // this person knows
  slowPick(files);
}

function extFor(type) { return type === 'image/png' ? 'png' : /hei[cf]/.test(type) ? 'heic' : type === 'image/webp' ? 'webp' : 'jpg'; }
/** The file a friend gets: the photo itself, under a plain name. */
const forSending = (id, file, type) => new File([file], `photo-${String(id).padStart(3, '0')}.${extFor(type)}`, { type });
const isHeic = (file) => /^image\/hei[cf]/.test(file.type) || /\.hei[cf]$/i.test(file.name);

const asPhoto = (id, file) => ({ id, file, shareFile: isHeic(file) && Copies.careful() !== 'off' ? null : forSending(id, file, file.type || 'image/jpeg'), thumbUrl: '', count: 0, error: null }); // null: Copies makes one

/** Scans these photos: a new batch, more for the one on screen, or more in the middle of a scan. */
function scanFiles(files) {
  const fresh = !S.scan.running && S.screen !== 'results';
  if (fresh) resetBatch(false);
  const first = S.photos.length, added = files.map((file) => asPhoto(S.nextPhoto++, file));
  S.photos.push(...added);
  logEvent(S.scan.running ? `${files.length} more photos` : `Scanning ${files.length} photos`);
  startScan(added, first);
  Night.add(added);
  window.__spy('page', 'picked'); window.__probe(files); previews(added);
}
/** first: how many of the batch were checked before. */
function startScan(added, first) {
  const during = S.scan.running;
  if (!during) {
    S.scan = { running: true, done: first, startIndex: first, t0: performance.now(), stage: {} };
    $('scan-grid').replaceChildren(); $('live-people').replaceChildren(); S.live = [];
  }
  S.scan.total = S.photos.length;
  keepAwake(true);
  addTiles(added);
  updateScanCount();
  renderScanTitle();
  go('scan');
  S.engine.add(added);
}

/** The scanner moved to another face model in the middle of a batch: everything is read again. */
function rescan() {
  S.instances = []; S.live = []; $('live-people').replaceChildren(); $('scan-grid').replaceChildren();
  for (const p of S.photos) {
    if (p.thumbUrl) URL.revokeObjectURL(p.thumbUrl);
    p.thumbUrl = ''; p.count = 0; p.error = null;
  }
  addTiles(S.photos);
  Object.assign(S.scan, { startIndex: 0, done: 0, stage: {} });
  updateScanCount();
  syncModel();
}

/** Ends a batch early with whatever was checked. */
function dropUnscanned() {
  S.scan.running = false;
  S.photos = S.photos.filter((p) => p.thumbUrl);
  if (!S.photos.length) { go('home'); return; }
  inPhotoOrder();
  regroup();
  renderResults(true);
  go('results');
  Copies.next();
}
/** Photos come back in any order; the matching should not depend on it. */
function inPhotoOrder() { S.instances.sort((a, b) => a.photoId - b.photoId || a.id - b.id); }

function addTiles(photos) {
  const frag = document.createDocumentFragment();
  for (const p of photos) { p.tile = h('div', { class: 't pending' }); frag.append(p.tile); if (sight) sight.observe(p.tile); }
  $('scan-grid').append(frag);
}

/** Cameras put a small picture into every photo (EXIF, in the first 64 KB). All of them are on the screen long before the scanner
 *  has opened the photos. No picture: this photo has none (4 in 10 do not, nor does
 *  anything that came through WhatsApp), see quickLooks. turn: how the photo has to be turned, undefined: also mirrored. */
function preview(bytes) {
  const d = new DataView(bytes);
  if (d.byteLength < 200 || d.getUint16(0) !== 0xffd8) return null;
  let p = 2;
  while (d.getUint16(p) !== 0xffe1 || d.getUint32(p + 4) !== 0x45786966) { // "Exif"
    if (d.getUint8(p) !== 0xff || d.getUint8(p + 1) === 0xda) return { turn: 0 };
    p += 2 + d.getUint16(p + 2);
  }
  const t = p + 10, le = d.getUint16(t) === 0x4949;
  const list = (at) => { // one list of notes: what they say, and where the next list is
    const n = d.getUint16(at, le), says = {};
    for (let e = at + 2; e < at + 2 + n * 12; e += 12) says[d.getUint16(e, le)] = d.getUint16(e + 2, le) === 3 ? d.getUint16(e + 8, le) : d.getUint32(e + 8, le);
    return { says, next: d.getUint32(at + 2 + n * 12, le) };
  };
  const photo = list(t + d.getUint32(t + 4, le)), small = photo.next ? list(t + photo.next).says : {};
  const from = t + small[0x201], turn = { 1: 0, 3: 180, 6: 90, 8: 270 }[photo.says[0x112] || 1];
  if (!small[0x202] || turn === undefined || d.getUint16(from) !== 0xffd8 || from + small[0x202] > d.byteLength) return { turn };
  return { picture: new Blob([new Uint8Array(d.buffer, from, small[0x202])], { type: 'image/jpeg' }), turn };
}
/** The same from an iPhone's original. It says itself how it is turned. */
window.__probe = (files) => {
  const own = new Blob(['0123456789']), t0 = Date.now(); let n = 0;
  const look = (name, make) => { const t = Date.now(); let over = false; const id = ++n; setTimeout(() => { if (!over) window.__spy('page', 'STUCK ' + name + ' #' + id); }, 1000);
    make().then(() => { over = true; const ms = Date.now() - t; if (ms > 400) window.__spy('page', 'LATE ' + name + ' #' + id + ' ' + ms + ' ms'); }, (e) => { over = true; window.__spy('page', 'NO ' + name + ' ' + e); }); };
  const all = () => {
    look('own bytes', () => own.slice(0, 5).arrayBuffer()); look('last photo', () => files[files.length - 1].slice(0, 10).arrayBuffer());
    look('other lock', () => navigator.locks.request('spy', async () => {})); look('message', () => new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = r; c.port2.postMessage(1); }));
    navigator.locks.query().then((q) => { const h = q.held.filter((x) => x.name === 'ab3ath-open').length, w = q.pending.filter((x) => x.name === 'ab3ath-open').length; if (Date.now() - t0 > 3000 && !document.querySelector('#scan-grid img')) window.__spy('page', 'open lock held ' + h + ' waiting ' + w); });
  };
  all(); const id = setInterval(() => { if (Date.now() - t0 > 70000) clearInterval(id); else all(); }, 1000);
};
let heics = 0;
async function previewHeic(file) {
  const mine = ++heics; if (mine < 4 || mine % 25 === 0) { window.__spy('page', 'heic ' + mine + ': go'); const t = Date.now(); file.slice(0, 10).arrayBuffer().then(() => window.__spy('page', 'heic ' + mine + ': first bytes ' + (Date.now() - t))); }
  try { return await previewHeic0(file); } finally { if (mine < 4 || mine % 25 === 0) window.__spy('page', 'heic ' + mine + ': done'); }
}
async function previewHeic0(file) {
  const { smallHeic } = await import('./engine/small.js?v=' + BUILD), picture = await smallHeic(file);
  return picture && { picture, turn: 0 };
}
/** On Android the photos are being copied at the same time (engine/keep.js), and whoever reads them as well waits behind that. So
 *  the copier says how each one begins, and only when it has said nothing for 4 s the rest is read here, one after the other: a slow phone
 *  is still at it after 4 s, and 50 of them at once blocked its storage for 5 to 15 s. */
async function previews(photos) {
  if (OWN_COPY) { // (a copier that cannot work here says so at once: then nobody waits for it)
    for (const from = performance.now(); !Night.off && performance.now() - Math.max(Night.heard, from) < 4000;) await new Promise((r) => setTimeout(r, 100));
  }
  for (const p of photos) {
    if (!p.tile || p.tile.firstChild || p.plain !== undefined || (isHeic(p.file) && !WEBKIT)) continue; // (Chrome cannot show HEIC)
    if (isHeic(p.file)) previewHeic(p.file).catch(() => null).then((it) => { if (it) showPreview(p, it); else { p.plain = {}; quickLooks(); } }); // edited or saved by an app: often without
    else {
      const read = p.file.slice(0, 70000).arrayBuffer().then((b) => begins(p, b)).catch(() => {});
      if (OWN_COPY) await read;
    }
  }
}
/** How this photo begins is known now. */
function begins(p, bytes) {
  let it = null;
  try { it = preview(bytes); } catch (_) { /* damaged notes */ }
  if (it && it.picture) showPreview(p, it);
  else { p.plain = { turn: it ? it.turn : undefined, size: jpegSize(new DataView(bytes)) }; quickLooks(); }
}
/** Width and height as they are stored. null: another kind of picture, or they come later in the file. */
function jpegSize(d) {
  if (d.byteLength < 4 || d.getUint16(0) !== 0xffd8) return null;
  for (let p = 2; p + 9 <= d.byteLength && d.getUint8(p) === 0xff; p += 2 + d.getUint16(p + 2)) {
    const kind = d.getUint8(p + 1);
    if (kind >= 0xc0 && kind <= 0xcf && kind !== 0xc4 && kind !== 0xc8 && kind !== 0xcc) return [d.getUint16(p + 7), d.getUint16(p + 5)];
  }
  return null;
}
/* Photos without a small picture of their own are opened at an eighth of their size, one at a time: all of them as long as the
 * scanner is getting ready for the first one, afterwards (also when it has to start again, short of memory) only those on the screen. A graphics chip
 * is done with the next eight in a moment, there they are left out. */
let looking = false;
const sight = typeof IntersectionObserver === 'function' ? new IntersectionObserver((seen) => { for (const e of seen) e.target.inSight = e.isIntersecting; quickLooks(); }, { rootMargin: '0px 0px 100% 0px' }) : null; // and the screen below, for whoever scrolls
const wantsLook = (p, i) => p.plain && p.tile && !p.tile.firstChild && ((S.engine.state !== 'ready' && S.scan.done === S.scan.startIndex) || (p.tile.inSight && (S.engine.mode === 'gpu' ? i >= S.scan.done + 8 : p.scan !== 'busy')));
async function quickLooks() {
  if (looking) return;
  looking = true;
  for (let p; (p = S.photos.find(wantsLook));) {
    const { turn, size } = p.plain;
    p.plain = null;
    try { showPreview(p, { picture: await quickLook(p.file, turn, size), turn: 0 }); } catch (_) { /* it is seen when it is scanned */ }
  }
  looking = false;
}
/** The scanners open one photo at a time (engine/worker.js), and so does the page: with two at once Safari 17.5 took 52 s for one.
 *  They never wait longer than 5 s for the page. */
window.__spy = (who, s, at) => { const l = window.__lab; if (l) l.log('spy', [at || Date.now(), who, s]); };
{ let last = Date.now(); setInterval(() => { const n = Date.now(); if (n - last > 500) window.__spy('page', 'was held up ' + (n - last) + ' ms'); last = n; }, 100); }
function inTurn(open) {
  window.__spy('page', 'look: ask');
  if (!navigator.locks) return open();
  return new Promise((ok, no) => {
    navigator.locks.request('ab3ath-open', () => { window.__spy('page', 'look: go'); const it = open(); it.then(() => window.__spy('page', 'look: opened'), () => window.__spy('page', 'look: failed')); it.then(ok, no); return Promise.race([it.catch(() => {}), new Promise((r) => setTimeout(r, 5000))]); }).catch(no);
  });
}
/** Chrome before 97 always draws on the graphics chip, and to get a picture back from there takes long: 440 ms on a simulated Android 12. */
let saves;
function savesFast() {
  if (saves === undefined) { const x = document.createElement('canvas').getContext('2d', { willReadFrequently: true }); saves = !!x && 'willReadFrequently' in (x.getContextAttributes ? x.getContextAttributes() : {}); }
  return saves;
}
async function quickLook(file, turn, size) {
  let small;
  const eighths = size ? Math.ceil(8 * 300 / Math.max(...size)) : 9; // Chrome takes 1/8, 2/8 and 3/8, and wants to hear the exact size
  if (turn === 0 && eighths <= 3 && typeof ImageDecoder === 'function' && !WEBKIT) {
    const d = new ImageDecoder({ data: file.stream(), type: 'image/jpeg', desiredWidth: Math.ceil(size[0] * eighths / 8), desiredHeight: Math.ceil(size[1] * eighths / 8) });
    try { small = (await d.decode()).image; } finally { d.close(); }
  } else if (file.size < 25e6) {
    // Chrome before 112 and Safari 15 turn it without being told, and refuse the word. Whether they shrink a turned one rightly nobody knows, so it stays big
    const old = (e) => { if (!(e instanceof TypeError)) throw e; return turn === 0 ? createImageBitmap(file, { resizeWidth: 300 }) : createImageBitmap(file); };
    small = await inTurn(() => createImageBitmap(file, { imageOrientation: 'from-image', resizeWidth: 300 }).catch(old));
  }
  else return null;
  const w = small.displayWidth || small.width, k = document.createElement('canvas');
  // so there it goes on the page as it is, 0.25 MB each. NEVER in Safari, which keeps the whole photo behind it, 33 MB (version 81)
  const over = !WEBKIT && !savesFast() && small instanceof ImageBitmap && w <= 300 && $('scan-grid').querySelectorAll('canvas').length < 150 && k.getContext('bitmaprenderer');
  if (over) { over.transferFromImageBitmap(small); return k; }
  k.width = Math.min(300, w); k.height = Math.round((small.displayHeight || small.height) * k.width / w);
  k.getContext('2d', { willReadFrequently: true }).drawImage(small, 0, 0, k.width, k.height); // (in plain memory: to get it back from the graphics chip takes longer than all the rest)
  small.close();
  return k.toDataURL('image/jpeg', 0.7); // at once. Chrome puts toBlob off until the page has nothing to do, on phones up to 4 s (canvas_async_blob_creator.cc)
}
function showPreview(p, it) {
  if (!it || !it.picture || !p.tile || p.tile.firstChild) return; // (scanned in the meantime)
  if (it.picture instanceof HTMLCanvasElement) { it.picture.setAttribute('aria-hidden', 'true'); p.tile.append(it.picture); return; }
  const url = typeof it.picture === 'string' ? it.picture : URL.createObjectURL(it.picture), img = h('img', { src: url, alt: '', style: `transform: rotate(${it.turn}deg)` }), gone = () => URL.revokeObjectURL(url);
  img.addEventListener('load', gone); img.addEventListener('error', () => { gone(); img.remove(); });
  p.tile.append(img);
}

function renderScanTitle() {
  if (!S.scan.running) return;
  const e = S.engine;
  $('scan-title').textContent = e.state === 'ready' ? 'Finding people'
    : e.offline ? 'No connection'
    : S.scan.done > S.scan.startIndex ? 'One moment' // a scanner stopped and a new one is starting
      : e.pct > 0 && e.pct < 100 ? `Getting ready ${e.pct}%` : 'Getting ready';
}

function updateScanCount() {
  $('scan-done').textContent = String(S.scan.done);
  $('scan-total').textContent = String(S.scan.total);
  $('scan-bar').style.transform = `scaleX(${S.scan.total ? S.scan.done / S.scan.total : 0})`;
  // time left from the real pace since the scanner got the first photo (not counting the wait to get ready)
  const done = S.scan.done - S.scan.startIndex, left = S.scan.total - S.scan.done;
  let eta = '';
  if (S.engine.offline && S.engine.state !== 'ready') eta = 'Your photos wait here. It continues when you are back online.';
  else if (S.engine.fedAt && done >= 3 && left > 0) {
    const s = Math.ceil(((performance.now() - S.engine.fedAt) / done) * left / 1000);
    eta = s <= 3 ? 'Almost done' : s < 60 ? `About ${s} s left` : `About ${Math.ceil(s / 60)} min left`;
  }
  $('scan-eta').textContent = eta;
}

function onPhoto(photo, m) {
  const tile = photo.tile;
  if (m.error) {
    photo.error = m.error;
    logEvent(`Photo ${photo.id} could not be read: ${m.error}`);
  } else {
    const r = m.result, people = [];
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
      people.push({ id: it.id, face: it.face, body: it.body, size: it.size, avatar: inst.avatar });
      if (it.face) addLive(it);
    }
    Night.note({ seen: photo.id, model: S.engine.model, thumb: r.thumb, people });
    if (tile) {
      const img = h('img', { src: photo.thumbUrl, alt: '' }), small = tile.firstChild;
      if (small) { img.className = 'still'; img.decode().catch(() => {}).then(() => { small.remove(); if (small instanceof HTMLCanvasElement) small.width = small.height = 0; /* gives the memory back now */ tile.append(img); }); } else tile.append(img);
    }
  }
  if (tile) tile.classList.remove('pending');
  photo.tile = null;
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
/* When another app needs room, an iPhone closes the page that holds the most, and all photos would have to be chosen again.
 * After a scan that is mostly the scanner, and nobody needs it while they are in WhatsApp. */
document.addEventListener('visibilitychange', () => { if (document.hidden && S.screen === 'results') S.engine.rest(); });
setInterval(() => { if (!S.scan.running && wakeLock) keepAwake(false); }, 2000); // every way a scan can end lets the screen sleep again

function finishScan() {
  S.scan.running = false;
  const ms = performance.now() - S.scan.t0;
  const n = S.scan.total - S.scan.startIndex;
  S.scan.lastMs = ms; S.scan.lastN = n;
  Night.falls = 0;
  logEvent(`Scanned ${n} photos in ${(ms / 1000).toFixed(1)} s (${Math.round(ms / Math.max(1, n))} ms per photo)`);
  inPhotoOrder();
  regroup();
  renderResults(true);
  go('results');
  Copies.next();
}

$('stop-scan').addEventListener('click', () => {
  if (!S.scan.running) return;
  S.engine.stop();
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
function markSent(g, ids, again) {
  if (again) for (const m of g.members) S.sent.delete(m.id); // the second time around starts from the first photo
  let s = S.sent.get(g.anchor);
  if (!s) { s = new Set(); S.sent.set(g.anchor, s); }
  ids.forEach((id) => s.add(id));
}
/** { total, left, done }: left = photos not sent yet */
function sendState(g) {
  const all = photosFor(g);
  const sent = sentSetFor(g);
  const open = all.filter((p) => !sent.has(p.id)), left = open.length;
  return { total: all.length, left, next: carry(open.length ? open : all).length, done: all.length > 0 && left === 0, partial: left > 0 && left < all.length };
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
  Night.save();
  if (inlineAnchor != null) { rowsStale = true; return; } // someone is typing a name in a row: rebuilding would drop it
  const main = mainGroups(), once = onceGroups();
  const noPeople = S.photos.filter((p) => !p.count && !p.error).length, bad = S.photos.filter((p) => p.error).length;
  const who = main.length ? `${plural(main.length, 'person', 'people')}.`
    : once.length ? `${plural(once.length, 'person', 'people')}.` : 'Nobody.';
  $('results-title').replaceChildren(`${plural(S.photos.length, 'photo', 'photos')}.`, h('br'), h('em', {}, who));
  parkPanel();
  if (!main.length && once.length) $('others').open = true; // nothing up top, so show them straight away
  $('results-sub').textContent = (bad ? `${plural(bad, 'photo', 'photos')} could not be opened. ` : '')
    + (noPeople ? `${noPeople} with nobody in ${noPeople === 1 ? 'it' : 'them'}${S.settings.noFace && main.length ? ', sent to everyone' : ''}. ` : '')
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
  const pill = h('button', { class: 'pill' + (done ? ' done' : '') + (pop ? ' pop' : ''), type: 'button', 'aria-label': `Send ${n} photos to ${g.name || 'this person'}` }, pillLabel(g));
  pill.addEventListener('click', () => shareGroup(g, pill));
  const li = h('li', { class: 'row' + (done ? ' sent' : '') + (saCurrent() === g ? ' next' : ''), 'data-anchor': g.anchor }, main, pill);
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

/* ---------------- iPhone originals: JPEG copies for sending ---------------- */
/* An iPhone hands its photos over much faster when it does not convert them first. They come as HEIC then, which WhatsApp can
 * show as a file and older phones cannot open. So engine/copies.js converts them while the results are already on screen:
 * whoever was tapped first, then the people from the top of the list. */
const Copies = {
  worker: null, now: null, timer: 0, wanted: null, made: 0, failed: 0, ms: 0, ours: false,
  left: (photos) => photos.filter((p) => !p.shareFile).length,
  /** Starts on the next copy, unless one is being made or a scan needs the phone. */
  next() {
    if (this.now || S.scan.running) return;
    const open = (p) => !p.shareFile;
    const first = [this.wanted && S.byInstance.get(this.wanted.anchor), panelOpen && currentGroup(), saCurrent(), ...mainGroups(), ...onceGroups()];
    let p = null;
    for (const g of first) if (g && (p = photosFor(g).find(open))) break;
    p = p || S.photos.find(open);
    const { flight } = S.engine, noted = flight.note && flight.note.phase === 'copy';
    if (!p) { if (noted) flight.clear(); return; }
    if (!this.worker) {
      const w = this.worker = new Worker('engine/copies.js?v=' + BUILD);
      w.onmessage = ({ data: m }) => { if (w === this.worker && this.now && this.now.id === m.id) this.done(this.now, m); };
      w.onerror = (e) => { if (e.preventDefault) e.preventDefault(); if (w === this.worker) this.stuck((e && e.message) || 'it stopped'); };
    }
    if (!noted) flight.set('copy');
    this.now = p;
    this.watch(45);
    this.worker.postMessage({ id: p.id, file: p.file, small: this.careful() === 'small' });
  },
  /** No answer for this many seconds with the page on screen: it is stuck. */
  watch(seconds) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { if (document.hidden) this.watch(seconds); else this.stuck('no answer'); }, seconds * 1000);
  },
  stuck(why) {
    const p = this.now;
    if (this.worker) this.worker.terminate();
    this.worker = null;
    if (p) this.done(p, null, why);
  },
  done(p, m, why = m && m.error) {
    clearTimeout(this.timer);
    this.now = null;
    if (S.photos.includes(p)) {
      if (why) { this.failed++; logEvent(`No JPEG copy of photo ${p.id}: ${why}. It goes out as it is`); } else { this.made++; this.ms += m.ms; this.ours = m.ours; }
      p.shareFile = why ? forSending(p.id, p.file, p.file.type || 'image/heic') : forSending(p.id, m.file, 'image/jpeg');
      if (!why && Night.id) Night.tell({ copy: p.id, file: m.file });
    }
    this.show();
    setTimeout(() => this.next()); // not from here: with hundreds of them the stack would grow
  },
  /**
   * Send was tapped before their copies were ready: they go first. A tap can open the share sheet for the next five seconds;
   * when it takes longer, the phone wants another tap. Resolves like shareGroup.
   */
  want(g, photos, btn) {
    const again = this.progress(g) != null && this.wanted.total; // the same button once more
    this.unwant();
    return new Promise((answer) => {
      this.wanted = { anchor: g.anchor, photos, btn, answer, until: performance.now() + 4500, total: again || this.left(photos) };
      this.show();
      this.next();
    });
  },
  unwant() {
    const w = this.wanted, g = w && S.byInstance.get(w.anchor);
    this.wanted = null;
    if (g) refreshSend(g);
    if (w) w.answer(false);
  },
  /** How far the tapped person's photos are, in percent. null: nobody is waiting for this one. */
  progress(g) {
    const w = this.wanted;
    return w && g && S.byInstance.get(w.anchor) === g ? Math.round(100 * (1 - this.left(w.photos) / w.total)) : null;
  },
  show() {
    const w = this.wanted;
    if (!w) return;
    const g = S.byInstance.get(w.anchor);
    if (!g) { this.unwant(); return; }
    if (this.left(w.photos)) { refreshSend(g); return; }
    this.wanted = null;
    const tapCounts = navigator.userActivation ? navigator.userActivation.isActive : performance.now() < w.until;
    refreshSend(g);
    if (tapCounts) shareGroup(g, w.btn).then(w.answer);
    else { toast(`${g.name ? `${g.name}'s photos are` : 'The photos are'} ready. Tap Send.`); w.answer(false); }
  },
  clear() {
    this.unwant();
    clearTimeout(this.timer);
    if (this.now) { this.now = null; this.worker.terminate(); this.worker = null; } // it was busy with a photo nobody needs any more
    this.made = this.failed = this.ms = 0;
  },
  /* A page that dies of too little memory while making copies: smaller ones the next time, then none (the originals are sent). */
  careful() { const c = local.get('copies', null); return c && c.ua === navigator.userAgent ? c.how : ''; },
  tooMuch() { local.set('copies', { how: this.careful() ? 'off' : 'small', ua: navigator.userAgent }); },
};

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
  const slice = carry(pool);
  const who = g.name || 'this person';
  if (!CAN_SEND) {
    toast(ELSEWHERE || IOS ? `This browser cannot send photos. Open ab3ath in ${ELSEWHERE || 'Safari'}.` : 'This browser cannot send photos. Open ab3ath on your phone to send them.');
    logEvent('Share not supported here');
    return Promise.resolve(false);
  }
  if (Copies.left(slice)) return Copies.want(g, slice, btn);
  const files = slice.map((p) => p.shareFile);
  if (!navigator.canShare({ files })) {
    toast(`Your phone would not share ${files.length} photos at once. Try fewer per share in Settings.`);
    logEvent(`canShare false for ${files.length} files`);
    return Promise.resolve(false);
  }
  shareBusy = true;
  if (btn) btn.classList.add('busy');
  const t0 = performance.now(), rest = pool.filter((p) => !slice.includes(p)), remaining = rest.length;
  const went = () => {
    markSent(g, slice.map((p) => p.id), !left.length);
    logEvent(`Shared ${who}: ${slice.length} photos, ${remaining} left (${Math.round(performance.now() - t0)} ms)`);
    if (remaining > 0) toast(`${slice.length} sent. Tap Send for the next ${carry(rest).length}.`);
    else { justSent.add(g.anchor); $('toast').classList.remove('show'); } // ("tap Send for the next ones" is over)
    return remaining === 0;
  };
  return navigator.share({ files }).then(went).catch((e) => {
    if (e && e.name === 'AbortError' && /failed/i.test(e.message)) { // not the person: Chrome could not read a photo back. It can the next time
      logEvent(`Share failed: ${who}: ${e.message}`);
      Promise.all(slice.map((p, i) => files[i].arrayBuffer().then((b) => (b.byteLength === files[i].size ? '' : 'short'), (err) => err.name).then((bad) => bad && `${p.id} ${bad} (${p.ours ? 'our copy' : 'as chosen'})`)))
        .then((bad) => logEvent(`Read again: ${bad.filter(Boolean).join(', ') || 'all of them'}`));
      toast('Your browser could not pass the photos on. Tap Send again.');
    }
    else if (e && e.name === 'AbortError') {
      logEvent(`Share cancelled: ${who}`);
      // Chrome of 2021 says so too when somebody taps More in its own list, and opens the phone's list after that
      if (/Android.* Chrome\/[789]\d\./.test(navigator.userAgent)) wentAway(30).then((yes) => { if (yes) { went(); refreshRows(); if (SA.active && saCurrent() === g && !remaining) { SA.i++; saAdvance(); } renderSendAll(); } });
    }
    else if (e && e.name === 'NotAllowedError' && slice.length > 10 && !IOS) { // one more browser with that limit
      shareMost = 10; local.set('shareMost', 10);
      logEvent(`${slice.length} photos refused, 10 at a time from now on`);
      toast('This browser takes 10 photos at a time. Tap Send again.');
    }
    else if (e && e.name === 'NotAllowedError' && slice.length === 1 && files[0].size > SHARE_BYTES) {
      logEvent(`Photo ${slice[0].id} is too big to share: ${Math.round(files[0].size / 1048576)} MB`);
      toast('This photo is too big for this browser to send.');
    }
    else { logEvent(`Share failed: ${who}: ${e && e.name} ${e && e.message}`); toast('Sharing did not work. Try again.'); }
    return false;
  }).finally(() => {
    shareBusy = false;
    if (btn) btn.classList.remove('busy');
    refreshRows();
    if (panelOpen) fillPersonSheet();
  });
}

/** Does another app come to the front within this many seconds? */
function wentAway(seconds) {
  return new Promise((done) => {
    const end = (yes) => { document.removeEventListener('visibilitychange', on); clearTimeout(timer); done(yes); };
    const on = () => { if (document.hidden) end(true); }, timer = setTimeout(end, seconds * 1000, false);
    document.addEventListener('visibilitychange', on);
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

/** Only the words change, not the rows: this runs for every copy that gets ready. */
function refreshSend(g) {
  for (const li of document.querySelectorAll(`.rows [data-anchor="${g.anchor}"]`)) li.querySelector('.pill').textContent = pillLabel(g);
  if (panelOpen && currentGroup() === g) updateSheetSend(g);
  renderSendAll();
}
function pillLabel(g) {
  const pct = Copies.progress(g);
  return pct != null ? `${pct}%` : sendState(g).done ? 'Sent' : 'Send';
}
function sendLabel(g) {
  const st = sendState(g), pct = Copies.progress(g);
  if (pct != null) return `Getting ready ${pct}%`;
  if (!st.total) return 'Nothing selected';
  if (st.done) return `Sent. Send ${st.total} again`;
  if (st.left > st.next) return st.partial ? `Send the next ${st.next}` : `Send the first ${st.next} of ${st.total}`;
  return st.partial ? `Send the other ${st.left}` : `Send ${plural(st.total, 'photo', 'photos')}`;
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
  const pct = Copies.progress(g), st = g && sendState(g);
  btn.querySelector('span').textContent = pct != null ? `Getting ready ${pct}%`
    : g ? `Send ${st.partial ? `${st.next} more ` : ''}to ${g.name || 'this person'} · ${SA.i + 1} of ${SA.queue.length}` : 'Send to everyone';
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
function saveSettings() { local.set('settings', { noFace: S.settings.noFace, batch: S.settings.batch, strict: S.settings.strict, v: 3 }); }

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
  await S.engine.choose();
  logEvent(`Trying ${S.engine.way} mode again`);
  S.engine.begin();
  $('st-gpu').hidden = true;
  toast('Trying the faster mode again. If it fails, the app switches back by itself.');
});

$('st-noface').addEventListener('change', (e) => { S.settings.noFace = e.target.checked; saveSettings(); refreshRows(); });
$('st-batch').closest('label').hidden = shareMost <= 10; // nothing to choose there
$('st-batch').addEventListener('change', (e) => { S.settings.batch = parseInt(e.target.value, 10) || 0; saveSettings(); });
$('st-strict').addEventListener('input', (e) => {
  S.settings.strict = parseInt(e.target.value, 10);
  e.target.style.setProperty('--fill', `${S.settings.strict * 25}%`);
  $('st-strict-label').textContent = STRICT[S.settings.strict].label;
  saveSettings();
  if (S.instances.length) { regroup(); refreshRows(); }
});
$('start-over').addEventListener('click', startOver);
$('st-reset').addEventListener('click', startOver);
function startOver() {
  if (S.photos.length && !confirm('Clear these photos and start over? Saved people stay.')) return;
  resetBatch(true);
  if (SA.active) saStop();
  closePerson();
  closeSheet('sheet-settings');
  go('home');
}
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
  S.scan.running = false;
  S.engine.clear();
  Copies.clear();
  Night.drop();
  syncModel();
  resetPhotos();
  if (log) logEvent('Started over');
}
function resetPhotos() {
  for (const p of S.photos) if (p.thumbUrl) URL.revokeObjectURL(p.thumbUrl);
  for (const i of S.instances) URL.revokeObjectURL(i.avatarUrl);
  S.photos = []; S.instances = []; S.groups = []; S.byInstance = new Map();
  S.names.clear(); S.merges = []; S.hidden.clear(); S.excluded.clear(); S.sent.clear(); S.live = [];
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
    `Engine: ${e.backend || S.engine.state}${e.model ? `, face model ${e.model}` : ''}${e.lanes > 1 ? `, ${e.lanes} side by side` : ''}, ${S.engine.mode} mode${e.runtime ? `, ${e.runtime} runtime` : ''}${e.check != null ? `, self-check ${e.check}` : ''}`,
    `Model download ${e.downloadMs ?? '-'} ms, setup ${e.createMs ?? '-'} ms, warm-up ${e.warmupMs ?? '-'} ms`,
    `Photos scanned: ${scanned}${S.scan.lastN ? `, last batch ${S.scan.lastN} in ${(S.scan.lastMs / 1000).toFixed(1)} s` : ''}`,
    `Per photo: decode ${per('decode')}, faces ${per('faceDetect')} + ${per('faceEmbed')}, people ${per('personDetect')} + ${per('bodyEmbed')}, previews ${per('crops')}`,
    `Found: ${S.instances.filter((i) => i.face).length} faces, ${S.instances.filter((i) => i.body).length} bodies, ${n} people sightings, ${S.groups.length} groups`,
    `Matching: ${(STRICT[S.settings.strict] || STRICT[2]).label}`,
    `Saved people: ${S.people.length}${S.people.length ? ` (oldest saved ${new Date(Math.min(...S.people.map((p) => p.createdAt))).toLocaleString()})` : ''}`,
    `Storage kept: ${S.persisted == null ? 'not asked' : S.persisted ? 'yes' : 'no'}. These photos: ${Night.off ? 'not kept' : Night.id ? 'kept' : 'none'}`,
    `Can share files: ${CAN_SEND ? 'yes' : 'no'}${Copies.made || Copies.failed ? `. JPEG copies: ${Copies.made} made${Copies.ours ? ' (by the app, this browser cannot save pictures)' : ''}, ${Math.round(Copies.ms / Math.max(1, Copies.made))} ms each, ${Copies.failed} failed, ${Copies.left(S.photos)} to go` : ''}`,
    `Browser: ${navigator.gpu ? 'GPU' : 'no GPU'}, ${navigator.hardwareConcurrency || '?'} cores${navigator.deviceMemory ? `, ${navigator.deviceMemory} GB` : ''}`,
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
let toastTimer = 0, toastFor = 0;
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
  toastFor = actionLabel ? 4500 : 2800;
  toastClock();
}
/** What was said while WhatsApp was in front is still there when the person comes back. */
function toastClock() {
  clearTimeout(toastTimer);
  if (!document.hidden) toastTimer = setTimeout(() => $('toast').classList.remove('show'), toastFor);
}
document.addEventListener('visibilitychange', toastClock);

/* ---------------- install tip (not yet on the Home Screen) ---------------- */
(function installTip() {
  const tip = $('install-tip'), standalone = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
  tip.hidden = standalone || !IOS || local.get('tipDismissed', false);
  const close = () => {
    if (reduceMotion()) { tip.hidden = true; return; }
    tip.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(0.97)' }], { duration: 180, easing: 'ease-out' }).onfinish = () => { tip.hidden = true; };
    setTimeout(() => { tip.hidden = true; }, 260);
  };
  $('install-tip-x').addEventListener('click', () => { local.set('tipDismissed', true); close(); });
  /* Chrome on Android offers this by itself, in a bar at the bottom that lies on the Send button. So it stays quiet and the tip
   * asks instead, with one tap: https://developer.mozilla.org/docs/Web/API/BeforeInstallPromptEvent */
  window.addEventListener('beforeinstallprompt', (e) => {
    if (!/Android/.test(navigator.userAgent)) return;
    e.preventDefault();
    const add = h('button', { type: 'button', class: 'link' }, 'Add to Home Screen');
    add.addEventListener('click', () => {
      e.prompt(); // (works once. If the answer is no, Chrome asks us again some other day)
      e.userChoice.then((c) => logEvent(`Home Screen: ${c.outcome}`)).catch(() => {});
      close();
    });
    $('install-how').replaceChildren('It can open like an app, even without a connection.', h('br'), add);
    tip.hidden = local.get('tipDismissed', false);
  });
  window.addEventListener('appinstalled', close);
})();

/* ---------------- wiring ---------------- */
$('pick').addEventListener('click', () => (ELSEWHERE ? openElsewhere() : pickPhotos()));
$('add-more').addEventListener('click', pickPhotos);
$('add-during').addEventListener('click', pickPhotos);

const demo = { start() { startMarquee(); }, stop() {} }; // the home rows: started (and measured) whenever home shows

/** Makes the app open fast and without a connection from the second visit on (sw.js). On a first visit it comes after the
 *  scanners: they fetch and save their own files, and until a service worker runs, everything the page asks for waits for it. */
let registered = false;
function startServiceWorker() {
  if (registered || !('serviceWorker' in navigator)) return;
  registered = true;
  navigator.serviceWorker.register('sw.js').catch((e) => logEvent('Offline cache unavailable: ' + (e && e.message)));
}

(async function boot() {
  try { sessionStorage.removeItem('ab3ath:again'); } catch (_) { /* no storage */ } // see the head of index.html
  local.del('forceWasm'); // builds before 57
  const night = Night.start();
  const crash = await S.engine.prepare();
  if (crash && crash.phase === 'copy') Copies.tooMuch();
  const back = night && await Night.back(night, crash).catch((e) => { logEvent('Could not go on: ' + (e && e.message)); Night.drop(); resetPhotos(); return false; });
  if (!back) {
    if (crash && /scan|copy/.test(crash.phase) && !Night.found) toast('Your phone closed the page to save memory. ab3ath now uses a lighter mode: choose the photos again.');
    S.engine.begin();
  }
  document.documentElement.classList.remove('returning'); // see the head of index.html
  if (navigator.serviceWorker && navigator.serviceWorker.controller) startServiceWorker(); // is there a new version?
  if (!back) await loadPeople();
  renderHomePeople();
  if (back) return;
  $('screen-home').classList.add('entering');
  setTimeout(() => $('screen-home').classList.remove('entering'), 700);
  pickHint();
  demo.start();
  if (Night.found || local.get('kept', false) || local.get('copiesLeft', false)) Night.look(); // (copiesLeft: builds before 62)
  local.del('copiesLeft');
})();

// exposed for testing in the browser console
window.__ab3ath = { S, regroup, renderResults, go, openPerson, shareGroup, reportText, scanFiles };
