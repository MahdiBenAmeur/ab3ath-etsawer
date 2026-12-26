/* iPhone originals (HEIC) as JPEG, for sending. The page (Copies in app.js) hands over one photo at a time.
 *
 * Full size, high quality, the photo's own colours. The page passes the copies on to engine/keep.js, which puts them on the
 * disk: a hundred of them would be too much for a phone's memory.
 *
 * Messages in:  { id, file, small }        make a copy (small: this phone has run out of memory doing it, so at half the size)
 * Messages out: { id, file, ms, ours } or { id, error } (ours: written by engine/jpeg.js, not by the browser) */
'use strict';
importScripts('heic.js' + self.location.search);

const QUALITY = 0.92, LESS = 0.8, MOST = 16e6; // WhatsApp takes photos of up to 16 MB (https://faq.whatsapp.com/425247423114725)
const now = () => performance.now();

/* ---------- picture ---------- */
/* iPhones have a largest canvas: 67 megapixels, 17 before iOS 18. The first size that works is kept for the photos after it. */
const SIZES = [67e6, 25e6, 16.7e6, 8e6];
const SAFARI = /AppleWebKit/.test(navigator.userAgent) && !/Chrome\//.test(navigator.userAgent); // and every browser on an iPhone
let step = 0;

/* Safari 27 on a Mac with macOS 26 cannot save any picture, whichever way it is asked. Then the copy is written here, from its pixels. */
let ours = false;
async function savesPictures() {
  const c = new OffscreenCanvas(8, 8);
  c.getContext('2d').fillRect(0, 0, 8, 8);
  return c.convertToBlob({ type: 'image/jpeg' }).then((b) => b.size > 0, () => false);
}
function writeOurs(bmp) {
  if (typeof writeJpeg === 'undefined') importScripts('jpeg.js' + self.location.search);
  const { width: w, height: h } = bmp, c = new OffscreenCanvas(w, Math.min(h, 256)), x = c.getContext('2d', { alpha: false, willReadFrequently: true });
  const strip = (top, rows) => { x.drawImage(bmp, 0, top, w, rows, 0, 0, w, rows); return x.getImageData(0, 0, w, rows).data; };
  try { const b = writeJpeg(w, h, strip, QUALITY); return b.size > MOST ? writeJpeg(w, h, strip, LESS) : b; } finally { c.width = c.height = 1; bmp.close(); }
}

async function toJpeg(file, info, small) {
  for (; ; step++) {
    const how = { imageOrientation: 'from-image' };
    if (small && info && info.w * info.h > 8e6) how.resizeWidth = Math.round(info.w / 2); // opened at half the size it takes a quarter of the memory
    const old = (e) => { if (!(e instanceof TypeError)) throw e; const { imageOrientation, ...rest } = how; return createImageBitmap(file, rest); }; // (Chrome before 112 and Safari 15 do not know the word)
    const bmp = await createImageBitmap(file, how).catch(old), { width: w, height: h } = bmp;
    if (ours) return writeOurs(bmp);
    const k = Math.min(1, Math.sqrt(SIZES[step] / (w * h))), c = new OffscreenCanvas(Math.floor(w * k), Math.floor(h * k));
    let blob = null;
    try {
      const over = k === 1 && SAFARI && c.getContext('bitmaprenderer');
      if (over) over.transferFromImageBitmap(bmp); // takes it over: no second copy in memory. (Chrome loses how the photo is turned)
      else c.getContext('2d', { alpha: false, colorSpace: 'display-p3' }).drawImage(bmp, 0, 0, c.width, c.height);
      blob = await c.convertToBlob({ type: 'image/jpeg', quality: QUALITY });
      if (blob.size > MOST) blob = await c.convertToBlob({ type: 'image/jpeg', quality: LESS });
    } catch (e) {
      ours = !(await savesPictures());
      if (ours) step = -1; // the same photo once more, our way
      else if (step + 1 >= SIZES.length) { step = 0; throw e; }
    }
    bmp.close();
    c.width = c.height = 1; // gives the memory back now, not some time later
    if (blob && blob.type === 'image/jpeg' && blob.size > 1000) return blob;
    if (step + 1 >= SIZES.length) { step = 0; throw new Error('no JPEG came out'); }
  }
}

/* ---------- the camera's notes ---------- */
/* What comes out of a canvas has lost the time it was taken, and would show up as "today" in a friend's album. So the few notes
 * that matter go from the original into the copy. Where it was taken stays out. */
const MAIN = [0x10f, 0x110, 0x132], EXIF = [0x9003, 0x9004, 0x9010, 0x9011, 0x9291]; // camera, model, date; dates, time zones, fractions
function newNotes(t) {
  const little = t.getUint16(0) === 0x4949, u16 = (p) => t.getUint16(p, little), u32 = (p) => t.getUint32(p, little);
  const texts = (at, wanted) => {
    const out = [];
    let deeper = 0;
    for (let i = 0, n = u16(at); i < n; i++) {
      const e = at + 2 + 12 * i, tag = u16(e), size = u32(e + 4);
      if (tag === 0x8769) deeper = u32(e + 8);
      if (wanted.includes(tag) && u16(e + 2) === 2 && size < 200) { const p = t.byteOffset + (size > 4 ? u32(e + 8) : e + 8); out.push([tag, new Uint8Array(t.buffer.slice(p, p + size))]); }
    }
    return [out, deeper];
  };
  const [main, deeper] = texts(u32(4), MAIN), exif = deeper ? texts(deeper, EXIF)[0] : [];
  if (!main.length && !exif.length) return null;
  // a list is: how many, 12 bytes each, where the next list is (nowhere). Texts of more than 4 bytes come after the lists
  const second = 8 + 2 + 12 * (main.length + 1) + 4, padded = (b) => b.length + (b.length & 1);
  let end = second + 2 + 12 * exif.length + 4;
  const size = end + [...main, ...exif].reduce((s, [, b]) => s + (b.length > 4 ? padded(b) : 0), 0);
  const T = 10, bytes = new Uint8Array(T + size), out = new DataView(bytes.buffer);
  out.setUint16(0, 0xffe1); out.setUint16(2, 8 + size); out.setUint32(4, 0x45786966); // the JPEG part "Exif"
  out.setUint32(T, 0x4d4d002a); out.setUint32(T + 4, 8);
  const write = (at, entries) => {
    out.setUint16(T + at, entries.length);
    entries.forEach(([tag, b], i) => {
      const e = T + at + 2 + 12 * i;
      out.setUint16(e, tag);
      if (typeof b === 'number') { out.setUint16(e + 2, 4); out.setUint32(e + 4, 1); out.setUint32(e + 8, b); return; }
      out.setUint16(e + 2, 2); out.setUint32(e + 4, b.length);
      if (b.length > 4) { out.setUint32(e + 8, end); bytes.set(b, T + end); end += padded(b); } else bytes.set(b, e + 8);
    });
  };
  write(8, [...main, [0x8769, second]]);
  write(second, exif);
  return bytes;
}

async function copy(m) {
  const info = await heicInfo(m.file).catch(() => null);
  let blob = await toJpeg(m.file, info, m.small);
  try {
    const old = info && await info.notes(), notes = old && newNotes(old);
    if (notes) blob = new Blob([blob.slice(0, 2), notes, blob.slice(2)], { type: 'image/jpeg' });
  } catch (_) { /* a photo without notes is still a photo */ }
  return blob;
}

let queue = Promise.resolve();
onmessage = ({ data: m }) => {
  queue = queue.then(async () => {
    const t = now();
    try { const file = await copy(m); postMessage({ id: m.id, file, ms: Math.round(now() - t), ours }); } catch (e) { postMessage({ id: m.id, error: String((e && e.message) || e) }); }
  }).catch(() => {});
};
