/* The night, on the phone's own disk: the photos that were chosen, what was found in them, and what the person did with them.
 *
 * Phones close pages without asking when another app needs the memory, most often the very app the photos are sent with. Without
 * this, the person would come back to an empty page, choose every photo again, and wait again until Safari hands them over.
 *
 * One folder per night, in the browser's private folder for this site:
 *   p7      photo 7, as it was chosen
 *   c7      its JPEG copy, for an iPhone original (engine/copies.js makes those)
 *   notes   everything else, one note after the other. The newest note about a thing counts. When the phone closes the page in
 *           the middle of a note, all the ones before it are whole
 * The page that works on a night holds a lock with the name of its folder, so another tab leaves it alone.
 *
 * Messages in:  { open: id, bytes }            a new night, and how large its photos are
 *               { photo: n, file, back }, { copy: n, file }, { note }   keep these. back: say when it is on disk
 *               { drop }, { remove: id }       it is over, or another one is
 *               { load: id }                   → { night } or { night: null }, and this page goes on with it
 *               { find, load }                 → { found: { id, photos } or null, taken }, and what is too old is thrown away (taken:
 *                                                another open page has one). load: go on with it right away, → { night } as well
 *               { go }                         what is on the screen can be seen: copy now (only Android 12 and older wait for it)
 *               { again }                      the page was away and is back (Safari takes the lock from a page it puts aside)
 * Also out:     { copied: n, night, file }     that copy, now on disk instead of in memory
 *               { kept: n, night, file, read } that photo, on disk (file: null: it is not). read: after so many ms it was read
 *               { head: n, bytes }            how that photo begins, long before all of it is read
 *               { full: why }                  no more photos are kept, the rest is
 *               { off: why }                   there is no disk for us (private tabs), or it broke: nothing is kept */
'use strict';

const VERSION = 1;          // of the notes. Raise it when a change makes old notes useless
const HOURS = 24;           // how long a night waits for somebody to come back
const OURS = /^(night|copies)-/; // (copies-: before build 62)
const utf8 = new TextEncoder(), text = new TextDecoder(), wait = (ms) => new Promise((r) => setTimeout(r, ms));
let root = null, until = 0, folder = null, end = 0, unlock = null;

/* ---------- disk ---------- */
/** The browser's private folder for us. Chrome empties this one by itself when the time is over, also if nobody ever comes back
 *  (https://developer.mozilla.org/docs/Web/API/StorageBucketManager/open). Safari does so after a week without a visit. */
async function disk() {
  const ends = Date.now() + HOURS * 36e5;
  if (!root || (until && ends - until > 36e5)) { // somebody is still here: a little longer
    const own = navigator.storageBuckets && await navigator.storageBuckets.open('nights', { expires: ends }).catch(() => null);
    if (own) until = ends;
    if (!root) root = (own && await own.getDirectory().catch(() => null)) || await navigator.storage.getDirectory();
  }
  return root;
}
/** Writes a file of this night. at: behind what is good of it already. */
async function put(name, bytes, at = 0) {
  const entry = await folder.getFileHandle(name, { create: true });
  let out = null;
  for (let i = 0; !out; i++) {
    try { out = await entry.createSyncAccessHandle(); } catch (e) { if (i > 20 || !/NoModification|InvalidState/.test(e.name)) throw e; await wait(100); } // the page before still has it
  }
  try {
    await out.truncate(at);
    if (await out.write(new Uint8Array(bytes.buffer || bytes), { at }) !== bytes.byteLength) throw new Error('the disk is full');
  } finally { await out.close(); }
  return entry;
}

/* ---------- notes ---------- */
/** A plain thing that may hold lists of numbers and pictures, as bytes: two lengths, the text, the numbers and pictures. */
async function pack(x) {
  const parts = [];
  let size = 0;
  const keep = (mark, part, bytes) => { mark.at = [size, bytes]; size += bytes; parts.push(part); return mark; };
  const words = utf8.encode(JSON.stringify(x, (k, v) => (v instanceof Blob ? keep({ $: 'Blob', type: v.type }, v, v.size)
    : ArrayBuffer.isView(v) ? keep({ $: v.constructor.name }, v, v.byteLength) : v)));
  const out = new Uint8Array(8 + words.length + size), head = new DataView(out.buffer);
  head.setUint32(0, words.length); head.setUint32(4, size);
  out.set(words, 8);
  let at = 8 + words.length;
  for (const p of parts) {
    const b = p instanceof Blob ? new Uint8Array(await p.arrayBuffer()) : new Uint8Array(p.buffer, p.byteOffset, p.byteLength);
    out.set(b, at); at += b.length;
  }
  return out;
}
/** All whole notes of a night, put together. null: there are none, or they are too old. */
async function read(name) {
  const dir = await root.getDirectoryHandle(name), buf = await (await (await dir.getFileHandle('notes')).getFile()).arrayBuffer(), head = new DataView(buf);
  const out = { rest: null, model: null, sizes: new Map(), copies: new Map(), seen: new Map(), end: 0 };
  while (out.end + 8 <= buf.byteLength) {
    const from = out.end + 8, data = from + head.getUint32(out.end), to = data + head.getUint32(out.end + 4);
    if (to > buf.byteLength) break;
    const back = (k, v) => {
      if (!v || !v.$) return v;
      const bytes = buf.slice(data + v.at[0], data + v.at[0] + v.at[1]);
      return v.$ === 'Blob' ? new Blob([bytes], { type: v.type }) : new self[v.$](bytes);
    };
    const x = JSON.parse(text.decode(new Uint8Array(buf, from, data - from)), back);
    if (x.kept) out.sizes.set(x.kept, x.size);
    else if (x.copy) out.copies.set(x.copy, x.size);
    else if (x.seen) { out.seen.set(x.seen, x); out.model = x.model; }
    else if (x.rest) out.rest = x.rest;
    out.end = to;
  }
  const old = !out.rest || out.rest.v !== VERSION || !out.sizes.size || Date.now() - out.rest.at > HOURS * 36e5;
  return old ? null : out;
}
async function note(x) {
  const bytes = await pack(x);
  await put('notes', bytes, end); // (from there on: without a note that was cut off)
  end += bytes.length;
}

/* ---------- nights ---------- */
/** Waits at most this long for the page that has it. (After a reload, the page before may need a moment to go.) */
function lock(name, ms) {
  return new Promise((done) => {
    const over = new AbortController(), timer = setTimeout(() => over.abort(), ms);
    navigator.locks.request(name, { signal: over.signal }, () => { clearTimeout(timer); return new Promise((release) => done(release)); }).catch(() => done(null));
  });
}
async function open(id) {
  const name = 'night-' + id;
  unlock = await lock(name, 2500);
  if (!unlock) throw new Error('another page has it');
  folder = await root.getDirectoryHandle(name, { create: true });
  end = 0;
}
async function close() {
  const name = folder && folder.name, free = unlock;
  folder = unlock = null;
  if (name) await remove(name);
  if (free) free();
}
async function remove(name, dir = root) {
  for (let i = 0; i < 6; i++) try { await dir.removeEntry(name, { recursive: true }); return; } catch (e) { if (e.name === 'NotFoundError') return; await wait(250); } // (a page that is going may still write)
}

/** The newest night that no open page works on. The others are thrown away. */
async function find() {
  const held = new Set((await navigator.locks.query()).held.map((l) => l.name)), names = [], over = [];
  let best = null, taken = false;
  for await (const name of root.keys()) if (OURS.test(name)) { if (held.has(name)) taken = true; else names.push(name); }
  for (const name of names) {
    const n = name.startsWith('night-') && await read(name).catch(() => null);
    if (n && (!best || n.rest.at > best.at)) { if (best) over.push(best.name); best = { name, id: name.slice(6), at: n.rest.at, photos: n.sizes.size }; } else over.push(name);
  }
  for (const name of over) await remove(name);
  if (until) { // left from before this browser had a place that empties itself
    const plain = await navigator.storage.getDirectory(), old = [];
    for await (const name of plain.keys()) if (OURS.test(name) && !held.has(name)) old.push(name);
    for (const name of old) await remove(name, plain);
  }
  return { found: best, taken };
}
async function load(id) {
  const name = 'night-' + id, free = await lock(name, 2500), n = free && await read(name).catch(() => null);
  if (!n) { if (free) free(); return null; }
  unlock = free; end = n.end;
  folder = await root.getDirectoryHandle(name);
  const file = async (what, size) => { const f = await (await folder.getFileHandle(what)).getFile(); return f.size === size ? f : null; };
  const photos = await Promise.all(n.rest.photos.map(async ([num, called, type, error]) => {
    const it = n.sizes.has(num) && await file('p' + num, n.sizes.get(num)).catch(() => null), seen = n.seen.get(num);
    return it && { id: num, file: new File([it], called, { type }), error, seen: seen && seen.model === n.model ? seen : null,
      copy: n.copies.has(num) ? await file('c' + num, n.copies.get(num)).catch(() => null) : null };
  }));
  return { id, rest: n.rest, model: n.model, photos: photos.filter(Boolean) }; // (without the ones the page was closed on before they were written)
}

/* ---------- reading ahead ---------- */
/* Android 13 and newer give a chosen photo a new time of change when they had to forget its file in between, and Chrome then never
 * reads it again. A file that somebody holds open is not forgotten. So every photo is opened right away, that takes milliseconds,
 * and read to the end through the same opening. Writing is the slow part, it comes after that, one photo after the other.
 * Android 12 and older forget nothing. There the photos are read in turn, three at a time: 100 open ones are 200 MB that a slow phone
 * has to read before the first photo is whole. How they begin (that is where the small pictures are) is read first, 7 MB for all. */
const ROOM = 24e7;          // bytes in memory, for both: 100 open photos, as many as Android lets people choose, and a few whole ones
const WHOLE = 5e7;          // of these, always for photos that are read to the end, or nothing would move
const waiting = (m) => Math.min(m.file.size, 2097152); // what an open photo costs: Chrome puts its beginning in memory (blob_utils.cc)
const AHEAD = 6e7;          // bytes of whole photos in memory on Android 12 and older
let held = 0, reading = 0, opened = 0; // held: bytes of whole photos, opened: bytes of the beginnings
let forgets = null; // does this Android forget? null: not known yet
/** Chromes since 110 call every Android "10; K" in their name, and tell the real one only when they are asked. */
async function whichAndroid() {
  const d = navigator.userAgentData, name = /Android (\d+)(?!; K\))/.exec(navigator.userAgent);
  const said = d && d.platform === 'Android' && d.getHighEntropyValues ? (await d.getHighEntropyValues(['platformVersion'])).platformVersion : name && name[1];
  return !(parseInt(said, 10) < 13);
}
Promise.race([whichAndroid().catch(() => true), wait(500).then(() => true)]).then((yes) => { forgets = yes; ahead(); });
function hold(m) {
  opened += waiting(m);
  try { m.from = m.file.stream().getReader(); m.first = m.from.read(); m.first.then((c) => { if (m.photo && c.value && !m.begun) postMessage({ head: m.photo, bytes: c.value.slice(0, 70000) }); }).catch(() => {}); } catch (_) { m.from = {}; m.first = Promise.reject(new Error('no stream')); m.first.catch(() => {}); }
}
let go = false, soonest = 0; // Android 12 and older: nothing is lost by copying a little later, and a slow phone shows the photos sooner
const mayCopy = () => forgets !== false || go;
function goOn() { if (go) return; go = true; ahead(); work(); }
function ahead() {
  if (forgets === null) return;
  if (forgets) for (const m of later) {
    if (!m.back || m.from) continue;
    if (held + opened + waiting(m) > ROOM) break;
    hold(m);
  } else if (later.some((m) => m.back && m.photo && !m.begun && !m.early)) { beginnings(); return; }
  if (!mayCopy()) return;
  for (const m of later) {
    if (reading >= 3 || (held && held + m.file.size > (forgets ? Math.max(WHOLE, ROOM - opened) : AHEAD))) return;
    if (!forgets && m.back && !m.from) hold(m);
    if (m.from && !m.early) start(m);
  }
}
let beginning = false;
async function beginnings() {
  if (beginning) return;
  beginning = true;
  const one = async () => {
    for (let m; (m = later.find((x) => x.back && x.photo && !x.begun && !x.early));) {
      m.begun = true;
      const bytes = await m.file.slice(0, 70000).arrayBuffer().catch(() => null);
      if (bytes) postMessage({ head: m.photo, bytes: new Uint8Array(bytes) });
    }
  };
  await Promise.all([one(), one(), one(), one()]);
  beginning = false;
  ahead();
}
function start(m) {
  held += m.file.size; opened -= waiting(m); reading++;
  m.early = drink(m).catch(() => m.file.arrayBuffer()).catch(() => null).then((b) => { m.read = Math.round(performance.now() - m.came); reading--; ahead(); return b; });
}
/** The whole photo, through the opening that is there already. */
async function drink(m) {
  const all = new Uint8Array(m.file.size);
  let at = 0;
  for (let c = await m.first; !c.done; c = await m.from.read()) { all.set(c.value, at); at += c.value.length; }
  if (at !== all.length) throw new Error('cut off');
  return all.buffer;
}
/** Nobody wants these any more. */
function forget(list) {
  for (const m of list) if (m.early) held -= m.file.size; else if (m.from) { opened -= waiting(m); if (m.from.cancel) m.from.cancel().catch(() => {}); }
}

/* ---------- messages ---------- */
let full = false;
async function handle(m) {
  await disk();
  if (m.open) {
    // (Safari before 17 does not say how much there is, and asks the person at 1 GB)
    const { quota = 7e8, usage = 0 } = navigator.storage.estimate ? await navigator.storage.estimate() : {};
    if (quota - usage < m.bytes * 1.5) throw new Error('not enough room');
    full = false;
    await open(m.open);
  } else if (m.drop) await close();
  else if (m.remove) { if (folder && folder.name === 'night-' + m.remove) await close(); else await remove('night-' + m.remove); }
  else if (m.find) {
    const { found, taken } = await find();
    postMessage({ ask: m.ask, found, taken, night: m.load && found ? await load(found.id) : null });
  } else if (m.load) postMessage({ ask: m.ask, night: await load(m.load).catch(() => null) });
  else if (!folder) return;
  else if (m.again) {
    const { name } = folder;
    if (!(await navigator.locks.query()).held.some((l) => l.name === name)) unlock = await lock(name, 100) || unlock;
  } else if (m.photo || m.copy) {
    if (m.from && !m.early) start(m);
    const n = m.photo || m.copy, name = (m.photo ? 'p' : 'c') + n, bytes = !full && await (m.early || m.file.arrayBuffer().catch(() => null));
    const back = (file) => { if (m.back) postMessage({ kept: n, night: folder.name.slice(6), file, read: m.read }); };
    if (!bytes) { back(null); return; } // (it cannot be read: the scanner will say so)
    if (m.back && m.photo && !m.begun && !m.from) postMessage({ head: n, bytes: new Uint8Array(bytes.slice(0, 70000)) }); // the very first one
    const size = bytes.byteLength;
    let entry;
    try { entry = await put(name, bytes); } catch (e) {
      full = true;
      await folder.removeEntry(name).catch(() => {});
      postMessage({ full: String((e && e.message) || e) });
      back(null);
      return;
    }
    if (bytes.transfer) bytes.transfer(0); // gives the memory back now, not some time later
    await note(m.photo ? { kept: n, size } : { copy: n, size });
    if (m.back) back(await entry.getFile());
    if (m.copy) postMessage({ copied: n, night: folder.name.slice(6), file: await entry.getFile() });
  } else if (m.note) {
    if (m.note.rest) Object.assign(m.note.rest, { v: VERSION, at: Date.now() });
    await note(m.note);
  }
}

const soon = [], later = []; // notes are small and go first, the photos after them
let busy = false, off = false;
onmessage = ({ data }) => {
  if (data.go) { goOn(); return; }
  if (data.open) { go = false; clearTimeout(soonest); soonest = setTimeout(goOn, 8000); }
  if (data.drop) forget(later.splice(0));
  if (data.back) data.came = performance.now();
  (data.photo || data.copy ? later : soon).push(data);
  ahead();
  work();
};
async function work() {
  if (busy) return;
  busy = true;
  for (let m; (m = soon.shift() || (mayCopy() && later.shift())); m.early && (m.early = null, held -= m.file.size, ahead())) {
    if (off) { if (m.ask) postMessage({ ask: m.ask }); continue; }
    try { await handle(m); } catch (e) {
      off = true;
      if (folder) await folder.removeEntry('notes').catch(() => {}); // what is there now no longer fits the screen. (The photos stay as long as the page: it may be using them)
      postMessage({ ask: m.ask, off: String((e && e.message) || e) });
    }
  }
  busy = false;
}
