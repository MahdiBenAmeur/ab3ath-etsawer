/* The scanner, seen from the page. It decides how this phone scans, starts the workers (engine/worker.js), hands them
 * the photos and puts things right when something breaks. The app only sees: start, add, stop, and results.
 *
 * Ways to scan. A phone that fails moves down by itself and remembers it until its browser is updated:
 *   gpu   on the graphics chip (engine/gpu.js), with the accurate face model
 *   cpu   on the processor, with the light face model: up to four one-core scanners side by side, each with a photo of
 *         its own. That beats one scanner on four cores (1.5 to 1.9 times), needs no special page headers, and keeps
 *         a phone with two fast and four slow cores busy. When memory is short: four, then two, then one
 *   safe  one scanner on the other runtime, which has a different set of bugs */
export const WEBKIT = /Apple/.test(navigator.vendor || ''); // Safari, and every browser on an iPhone
/** Safari 27 and newer. Older ones scan on the processor: iOS 26 has WebGPU too, but its Safari closed the page with the engine
 *  before ours, and nobody has tried this one on a real iPhone with iOS 26. (?mode=gpu does.) */
const NEW_SAFARI = typeof WebAssembly === 'object' && typeof WebAssembly.Suspending === 'function';
const ENGINE = 2; // the graphics engine. 2, from build 66: our own. Phones that failed with the one before get another try

const IN_A_ROW = 4;      // burst shots are only recognised by the scanner that saw the shot before, so each takes a few in a row
const READ_AHEAD = 4;    // gpu: photos handed over early, so the next one is already open when the chip is free
const SILENCE = { gpu: 40, cpu: 90, safe: 90 }; // seconds without an answer before a scanner counts as stuck
const MAX_RESTARTS = 10;

function lanesFor() {
  const cores = navigator.hardwareConcurrency || 2, gb = navigator.deviceMemory || 4; // iPhones say 4 cores and no memory
  const small = gb <= 2 || typeof OffscreenCanvas === 'undefined'; // or an iPhone before iOS 16.4
  return Math.max(1, Math.min(4, cores, small ? 2 : 4));
}

export class Scanner {
  /** store: get/set/del that survive a reload. log: one line for the report. test: switches from the address (device
   *  tests). on: { state, ready, photo, rescan, finished, giveUp, avatar } */
  constructor({ version, store, log, test, on }) {
    Object.assign(this, { version, store, log, on, test: test || {} });
    this.state = 'loading'; // loading | ready | error
    this.mode = 'cpu';
    this.lanes = 1;         // how many scanners side by side
    this.crew = [];         // the ones running now
    this.photos = [];       // this batch: { id, file, scan: 'waiting' | 'busy' | 'done' }
    this.running = false;   // a batch is being scanned
    this.job = 0;
    this.pct = 0;
    this.stats = null;
    this.model = null;      // face model the finished photos of this batch were read with
    this.deaths = 0;
    this.naps = 0;          // times the phone took the graphics chip away while nobody looked
    this.back = -1e9;       // when the page was last opened again
    this.flight = new Flight(this);
    setInterval(() => this.tick(), 1000);
    // a failed download goes on as soon as the phone is back online or the app is opened again
    const retry = () => { if (this.state === 'error' && this.offline && !document.hidden) this.begin(); };
    window.addEventListener('online', retry);
    document.addEventListener('visibilitychange', () => { retry(); this.seen(!document.hidden); });
  }

  /* ---------- which way ---------- */
  async choose() {
    const note = this.store.get('mode', null);
    // (without lanes it was saved before build 59: 'safe' then meant the several cores that froze iPhones, so try again)
    const saved = note && (note.lanes || note.mode === 'cpu') && (note.ua === navigator.userAgent || note.until > Date.now()) ? note : null;
    let mode = saved ? saved.mode : 'cpu', lanes = Math.min(lanesFor(), (saved && saved.lanes) || 4);
    if (this.test.mode) mode = this.test.mode;
    else if (navigator.gpu && (NEW_SAFARI || !WEBKIT) && !(saved && saved.engine === ENGINE)) {
      try {
        if (await Promise.race([navigator.gpu.requestAdapter(), new Promise((r) => setTimeout(r, 3000))])) mode = 'gpu';
      } catch (_) { /* no usable GPU */ }
    }
    this.mode = mode;
    this.lanes = this.test.lanes || lanes;
  }
  get way() { return this.mode === 'cpu' ? `cpu x${this.lanes}` : this.mode; }
  /** Nothing is loading any more: all the scanners this phone gets are there, or none will be. */
  get settled() { return this.state === 'error' ? !this.offline : this.state === 'ready' && this.crew.length >= (this.mode === 'cpu' ? this.lanes : 1) && this.crew.every((l) => l.ready); }
  /** One step simpler. days: how long to remember it even if the browser is updated. */
  stepDown(why, days = 0) {
    const from = this.way;
    if (this.mode === 'gpu') this.mode = 'cpu';
    else if (this.mode === 'cpu' && this.lanes > 1) this.lanes >>= 1;
    else if (this.mode === 'cpu') this.mode = 'safe';
    else return false;
    this.log(`${why}. Switching from ${from} to ${this.way}`);
    this.remember(why, days);
    return true;
  }
  remember(why, days = 0) { this.store.set('mode', { mode: this.mode, lanes: this.lanes, engine: ENGINE, ua: navigator.userAgent, until: Date.now() + days * 864e5, why }); }

  /* ---------- starting ---------- */
  /** Picks the way. Returns what the phone was doing if it closed the page last time, else null. */
  async prepare() {
    const crash = this.flight.last();
    await this.choose();
    if (crash) {
      this.log(`Last time the phone closed the page (${crash.phase}, ${crash.way})`);
      if (crash.phase !== 'copy' && crash.way === this.way) {
        this.lanes = Math.min(this.lanes, crash.running || 1); // down from what really ran, not from what was planned
        this.stepDown('The phone closed the page', 14);
      }
    }
    return crash;
  }
  begin() {
    while (this.crew.length) this.dismiss(this.crew[0]);
    this.state = 'loading';
    this.offline = false;   // no connection: loading waits for it
    this.pct = 0;
    this.kit = null;
    this.flight.set(this.running ? 'scan' : 'start');
    this.hire();
    this.on.state();
  }
  hire() {
    const w = new Worker('engine/worker.js?v=' + this.version);
    const lane = { w, ready: false, busy: [], did: 0, quiet: 0, step: '', stats: null };
    w.onmessage = (e) => { if (this.crew.includes(lane)) this.heard(lane, e.data); };
    w.onerror = (e) => { if (e.preventDefault) e.preventDefault(); if (this.crew.includes(lane)) this.failed(lane, e.message || 'The scanner stopped unexpectedly'); };
    // One copy of the models serves them all: it goes from each scanner to the next when that one is ready. The compiled
    // runtime is shared for good, so the phone does not compile it four times.
    const kit = this.kit, files = (kit && kit.files) || {};
    if (kit) this.kit = { module: kit.module };
    const share = this.mode === 'cpu' && this.lanes > 1;
    w.postMessage({ type: 'init', base: location.href, kit, opts: { mode: this.mode, share, runtime: this.test.runtime, faceModel: this.test.face } }, Object.values(files));
    this.crew.push(lane);
    this.flight.update();
  }
  /** Stops a scanner; the photos it had go back in the queue. */
  dismiss(lane) {
    try { lane.w.terminate(); } catch (_) { /* already gone */ }
    this.crew = this.crew.filter((x) => x !== lane);
    for (const p of lane.busy) if (p.scan === 'busy') p.scan = 'waiting';
    for (const p of this.photos) if (p.lane === lane) p.lane = null;
    lane.busy = [];
  }
  /** Side by side, one at a time: each one starts when the last is ready. */
  grow() {
    while (this.crew.length > this.lanes && this.mode === 'cpu') this.dismiss(this.crew[this.crew.length - 1]);
    if (this.mode === 'cpu' && this.crew.length < this.lanes && this.crew.every((l) => l.ready)) this.hire();
  }

  /** Gives its memory back, hundreds of megabytes, until there are more photos. */
  rest() {
    const at = this.flight.note && this.flight.note.phase;
    if (this.running || this.state !== 'ready' || at === 'pick') return;
    while (this.crew.length) this.dismiss(this.crew[0]);
    this.kit = null;
    this.state = 'resting';
    if (at !== 'copy') this.flight.clear();
  }
  wake() { if (this.state === 'resting') this.begin(); }

  /** Photos that were read before the page was closed, with this face model. What is added now belongs to the same batch. */
  resume(photos, model) {
    for (const p of photos) { p.scan = 'done'; p.lane = null; p.tries = 0; }
    this.photos = photos;
    this.model = photos.length ? model : null;
    this.state = 'resting';
  }

  /* ---------- photos ---------- */
  /** More photos, also in the middle of a scan. */
  add(photos) {
    for (const p of photos) { p.scan = 'waiting'; p.lane = null; p.tries = 0; }
    this.photos.push(...photos);
    if (!this.running) { this.running = true; this.job++; this.restarts = 0; this.fedAt = 0; }
    this.flight.set('scan');
    if (this.state === 'error' || this.state === 'resting') this.begin();
    this.feed();
  }
  /** Stops the scan. Photos not checked yet are dropped. */
  stop() {
    if (this.running) this.flight.set('after');
    this.running = false;
    for (const l of this.crew) if (l.busy.length) l.w.postMessage({ type: 'cancel', job: this.job });
    this.job++; // ignore anything still coming
    this.photos = this.photos.filter((p) => p.scan === 'done');
  }
  clear() { this.stop(); this.photos = []; this.model = null; }

  /* On Android every photo is copied first (engine/keep.js). Reading it from the gallery a second time at the same moment makes both slow:
   * the scan ran at a quarter of its speed. So as long as copies keep coming, only what has come is scanned. */
  coming(p) { return !!p.coming && performance.now() - this.came < 4000; }
  arrived(p) { p.coming = false; this.came = performance.now(); this.feed(); }

  next(lane) {
    const q = this.photos;
    // a photo that stopped a scanner is kept for a fresh one: a tired scanner must not take the photo down with it
    const waiting = (p) => p.scan === 'waiting' && (!p.tries || !lane.did || !this.crew.some((l) => !l.did)), here = (p) => waiting(p) && !this.coming(p);
    const mine = q.find((p) => here(p) && p.tries) || q.find((p) => here(p) && p.lane === lane);
    if (mine) return mine;
    const from = q.findIndex((p) => here(p) && !p.lane);
    if (from >= 0) {
      for (let i = from; i < Math.min(q.length, from + IN_A_ROW) && waiting(q[i]) && !q[i].lane; i++) q[i].lane = lane;
      return q[from];
    }
    if (q.some((p) => this.coming(p))) { clearTimeout(this.look); this.look = setTimeout(() => this.feed(), 500); return null; }
    for (let i = q.length - 1; i >= 0; i--) if (waiting(q[i])) return q[i]; // help another one finish
    return null;
  }
  feed() {
    if (this.state !== 'ready' || !this.running || this.away) return;
    if (this.model && this.model !== this.stats.model) {
      // The phone moved to another mode with another face model. Fingerprints of two models cannot be compared, so
      // everything is read again and every face speaks the same language.
      for (const p of this.photos) p.scan = 'waiting';
      this.model = null;
      this.on.rescan();
    }
    for (const lane of this.crew) {
      while (lane.ready && lane.busy.length < (this.mode === 'gpu' ? READ_AHEAD : 1)) {
        const p = this.next(lane);
        if (!p) break;
        p.scan = 'busy';
        if (!this.fedAt) this.fedAt = performance.now();
        if (!lane.busy.length) lane.quiet = 0;
        lane.busy.push(p);
        p.read = p.file;
        lane.w.postMessage({ type: 'photo', job: this.job, key: p.id, file: p.file });
      }
    }
    if (this.photos.every((p) => p.scan === 'done')) {
      this.running = false;
      this.flight.set('after');
      this.on.finished();
    }
  }
  /** The face in a saved avatar, for a model this phone has not used before. */
  learn(id, blob) { const l = this.crew.find((x) => x.ready); if (l) l.w.postMessage({ type: 'avatar', id, blob }); return !!l; }

  heard(lane, m) {
    lane.quiet = 0;
    if (m.type === 'loading') {
      if (this.state === 'loading') { this.pct = m.total ? Math.round((m.got / m.total) * 100) : 0; this.offline = !!m.offline; this.on.state(); }
    } else if (m.type === 'step') {
      lane.step = m.step;
    } else if (m.type === 'ready') {
      lane.ready = true;
      lane.stats = m.stats;
      if (this.state === 'loading') {
        this.state = 'ready';
        this.stats = m.stats;
        const s = m.stats;
        this.log(`Engine ready on ${s.backend} (${s.model}, ${s.runtime}): download ${s.downloadMs} ms, setup ${s.createMs} ms, warm-up ${s.warmupMs} ms`);
        if (!this.running) this.flight.set('after');
        this.on.ready();
        this.on.state();
      }
      this.stats.lanes = this.crew.filter((l) => l.ready).length;
      if (m.kit) this.kit = this.crew.length < this.lanes ? m.kit : { module: m.kit.module };
      this.feed();
      this.grow();
    } else if (m.type === 'photo') {
      const at = lane.busy.findIndex((p) => p.id === m.key);
      if (at < 0) return;
      if (m.error && !m.decodeError && m.job === this.job) { this.failed(lane, m.error); return; } // its fault, not the photo's
      const [p] = lane.busy.splice(at, 1);
      lane.did++;
      if (m.job === this.job) {
        const more = m.decodeError && (p.read !== p.file ? Promise.resolve(true) : this.on.another(p));
        if (p.doubt) { p.doubt = false; p.scan = 'waiting'; } // read while the page was hidden: read it again
        else if (more) { // it could not be opened, but another file of the same photo is there or on its way (see Night in app.js)
          const { job } = this;
          p.scan = 'held';
          more.then((yes) => {
            if (job !== this.job || p.scan !== 'held') return;
            if (yes) p.scan = 'waiting'; else { p.scan = 'done'; this.on.photo(p, m); }
            this.feed();
          });
        } else {
          p.scan = 'done';
          if (!m.error) this.model = this.stats.model;
          this.on.photo(p, m);
        }
      }
      this.feed();
    } else if (m.type === 'error') {
      this.failed(lane, m.message);
    } else if (m.type === 'avatar') {
      this.on.avatar(m);
    } else if (m.type === 'decode' || m.type === 'encode') {
      pagePixels(m, lane.w);
    }
  }

  /* ---------- when something breaks ---------- */
  /**
   * A scanner failed or stopped answering. Once can be bad luck (the phone was locked and took the graphics chip away):
   * a new one takes over and tries the photo again. The same photo twice: on the graphics chip, move to the processor
   * and try it there; on the processor, that photo is the problem and is skipped. Failures at two different photos, or
   * no memory left (then it is not the photo's fault), move the phone one step down.
   */
  failed(lane, why) {
    const p = lane.busy[0], way = this.way, offline = /^download:/.test(why);
    this.dismiss(lane);
    if (this.mode === 'gpu' && !offline && (document.hidden || performance.now() - this.back < 5000) && ++this.naps < 20) {
      // A phone takes the graphics chip away from a page nobody looks at. Not a failure: start again when it is looked at.
      this.log('The graphics chip was taken away while the page was hidden');
      if (document.hidden) this.asleep = true; else this.begin();
      return;
    }
    if (!lane.ready) {
      if (this.state === 'ready' && this.crew.length) { // the first one works: go on without this one
        this.log(`Scanner ${this.crew.length + 1} did not start: ${why}`);
        this.lanes = this.crew.length;
        if (!offline) this.remember(why);
        this.feed();
        return;
      }
      this.log('Engine error: ' + why);
      if (this.mode === 'cpu') this.lanes = 1; // not even one can start here: skip to the other runtime
      if (!offline && this.stepDown(why)) this.begin(); else this.giveUp(why, offline);
      return;
    }
    if (!this.running || !p) {
      this.log('Engine error: ' + why);
      if (++this.deaths > 3) this.giveUp(why); else if (this.crew.length) this.grow(); else this.begin();
      return;
    }
    this.log(`The scanner stopped at photo ${this.photos.indexOf(p) + 1} of ${this.photos.length}: ${why}`);
    this.restarts++;
    const memory = /memory|allocat/i.test(why);
    if (++p.tries > 1 && this.mode !== 'gpu' && !(memory && this.mode !== 'safe')) { p.scan = 'done'; this.on.photo(p, { error: 'It stopped the scanner twice', decodeError: true }); }
    else if (p.tries > 1 || this.restarts > 1 || memory) this.stepDown(why);
    if (this.restarts > MAX_RESTARTS) { this.stop(); this.begin(); this.on.giveUp('The scanner keeps stopping on this phone.'); return; }
    if (this.crew.length && way === this.way) { this.grow(); this.feed(); } else this.begin(); // one step down: all of them start clean
  }
  giveUp(why, offline) {
    while (this.crew.length) this.dismiss(this.crew[0]);
    this.state = 'error';
    this.error = why;
    this.offline = !!offline;
    this.waited = 0;
    this.flight.clear();
    this.on.state();
    if (this.running && !offline) { this.stop(); this.on.giveUp(why); } // without a connection the photos wait here
  }
  /** Nobody should sit in front of a scanner that stopped answering. Counted only while the page is on screen (a locked
   *  phone pauses everything, and that is fine). */
  tick() {
    if (document.hidden) return;
    if (this.settled) this.on.settled();
    if (this.state === 'error' && this.offline && ++this.waited > 15) this.begin();
    for (const lane of [...this.crew]) {
      lane.quiet++;
      if (lane.ready) {
        const limit = SILENCE[this.mode] * (lane.stats.runtime === 'old' ? 3 : 1);
        if (this.running && lane.busy.length && lane.quiet >= limit) this.failed(lane, `No answer for ${lane.quiet} s`);
      } else if (lane.quiet >= 60) {
        if (/^(setup|warm-up)/.test(lane.step)) this.failed(lane, `No answer for 60 s during ${lane.step}`);
        else { this.log('The download stalled; trying again'); this.dismiss(lane); this.hire(); } // keeps what is already saved on the phone
      }
    }
  }
  /** Safari stops a hidden page's graphics work, and has been seen to report it as done with wrong numbers. So nothing
   *  new is sent while hidden, and what was in flight is read again. */
  seen(visible) {
    if (visible) this.back = performance.now();
    if (visible && this.asleep) { this.asleep = false; this.begin(); return; }
    this.away = !visible && WEBKIT && this.mode === 'gpu';
    if (this.away) { for (const l of this.crew) for (const p of l.busy) p.doubt = true; return; }
    if (WEBKIT && this.mode === 'gpu') for (const l of this.crew) l.quiet = Math.max(l.quiet, SILENCE.gpu - 12); // back: the lost work never answers
    this.feed();
  }
}

/* Flight recorder. A phone that runs out of memory closes the page without a word, and Safari opens it again as if
 * nothing happened. So while the scanner works, a note in storage says what it was doing. A note still there at the
 * next start means the page died, and the app goes on in a simpler way instead of dying again. */
class Flight {
  constructor(scanner) {
    this.s = scanner;
    this.note = null;
    // closed, reloaded or left by the person: not a crash
    document.addEventListener('visibilitychange', () => this.update());
    window.addEventListener('pagehide', () => this.update(true));
    window.addEventListener('pageshow', () => this.update());
  }
  /** 'start' the scanner, 'pick' photos, 'scan' them, 'after': the seconds after the work, when Safari 26 used to die, and
   *  'copy': making JPEG copies (app.js), which has nothing to do with the way of scanning */
  set(phase) {
    clearTimeout(this.timer);
    this.note = { phase };
    this.update();
    if (phase === 'after') this.timer = setTimeout(() => this.clear(), 20000);
  }
  update(away = document.hidden) {
    if (!this.note) return;
    Object.assign(this.note, { way: this.s.way, running: this.s.crew.length, ua: navigator.userAgent, away });
    this.s.store.set('flight', this.note);
  }
  clear() { clearTimeout(this.timer); this.note = null; this.s.store.del('flight'); }
  last() {
    const f = this.s.store.get('flight', null);
    this.s.store.del('flight');
    return f && f.way && !f.away && f.ua === navigator.userAgent ? f : null;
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
