/* HEIC files, the way an iPhone keeps its photos: boxes in boxes. The box "meta" lists everything the file holds (the photo in
 * tiles, a small copy, a depth map, the camera's notes) and which properties belong to what. Loaded by the workers when the
 * first such photo comes in. */
'use strict';

/**
 * { w, h, turned, notes } of the photo in this file: its size once it is upright, whether it is stored on its side, and
 * notes(), which reads the camera's notes (EXIF) as a DataView or null. null: another kind of file. Throws on a damaged one.
 */
async function heicInfo(file) {
  const read = async (from, to) => new DataView(await file.slice(from, to).arrayBuffer());
  const word = (v, p) => String.fromCharCode(v.getUint8(p), v.getUint8(p + 1), v.getUint8(p + 2), v.getUint8(p + 3));
  let d = await read(0, 1 << 17), at = 0, size = 0;
  if (d.byteLength < 16 || word(d, 4) !== 'ftyp') return null;
  for (let i = 0; ; i++) { // the outer boxes, until "meta"
    const here = at + 16 <= d.byteLength, head = here ? d : await read(at, at + 16), p = here ? at : 0;
    if (i > 20 || head.byteLength < p + 16) return null;
    size = head.getUint32(p) === 1 ? Number(head.getBigUint64(p + 8)) : head.getUint32(p);
    if (word(head, p + 4) === 'meta') break;
    if (size < 8) return null;
    at += size;
  }
  if (size > 1 << 22) return null;
  if (at + size > d.byteLength) { d = await read(at, at + size); at = 0; }

  const boxes = (from, to) => { // name -> [from, to] of what is in it; of two with the same name, the first
    const out = { all: [] };
    for (let p = from; p + 8 <= to;) {
      const n = d.getUint32(p), name = word(d, p + 4), box = [p + 8, p + n];
      if (n < 8 || p + n > to) break;
      out.all.push([name, ...box]);
      if (!out[name]) out[name] = box;
      p += n;
    }
    return out;
  };
  const meta = boxes(at + 12, at + size);
  if (!meta.pitm || !meta.iprp) return null;
  const props = boxes(...meta.iprp), list = boxes(...props.ipco).all, [links] = props.ipma;
  const photo = d.getUint8(meta.pitm[0]) ? d.getUint32(meta.pitm[0] + 4) : d.getUint16(meta.pitm[0] + 4);
  const longIds = d.getUint8(links) > 0, wide = d.getUint8(links + 3) & 1;
  let w = 0, h = 0, cut = null, turned = false;
  for (let p = links + 8, n = d.getUint32(links + 4); n > 0 && !w; n--) {
    const id = longIds ? d.getUint32(p) : d.getUint16(p); p += longIds ? 4 : 2;
    for (let k = d.getUint8(p++); k > 0; k--, p += wide ? 2 : 1) {
      const prop = id === photo && list[(wide ? d.getUint16(p) & 0x7fff : d.getUint8(p) & 0x7f) - 1];
      if (prop && prop[0] === 'ispe') { w = d.getUint32(prop[1] + 4); h = d.getUint32(prop[1] + 8); }
      if (prop && prop[0] === 'clap') cut = [0, 8].map((q) => d.getUint32(prop[1] + q) / d.getUint32(prop[1] + q + 4)); // sizes in here are even; the odd line is cut off
      if (prop && prop[0] === 'irot') turned = !!(d.getUint8(prop[1]) & 1); // in quarter turns
    }
  }
  if (!w || !h) return null;
  if (cut && cut[0] >= 1 && cut[0] <= w && cut[1] >= 1 && cut[1] <= h) [w, h] = cut.map(Math.round);

  async function notes() {
    if (!meta.iinf || !meta.iloc) return null;
    // which entry they are
    let p = meta.iinf[0], id = -1;
    const many = d.getUint8(p) > 0;
    let n = many ? d.getUint32(p + 4) : d.getUint16(p + 4);
    for (p += many ? 8 : 6; n > 0 && id < 0; n--) {
      const version = d.getUint8(p + 8), long = version === 3, kind = p + 12 + (long ? 4 : 2) + 2;
      if (version >= 2 && word(d, kind) === 'Exif') id = long ? d.getUint32(p + 12) : d.getUint16(p + 12);
      p += d.getUint32(p);
    }
    if (id < 0) return null;
    // and where they are
    p = meta.iloc[0];
    const version = d.getUint8(p), sizes = d.getUint16(p + 4), [offsetSize, lengthSize, baseSize, indexSize] = [sizes >> 12, sizes >> 8 & 15, sizes >> 4 & 15, version ? sizes & 15 : 0];
    const next = (bytes) => { let x = 0; for (; bytes > 0; bytes--) x = x * 256 + d.getUint8(p++); return x; };
    p += 6;
    for (let items = next(version < 2 ? 2 : 4); items > 0; items--) {
      const item = next(version < 2 ? 2 : 4), inside = version ? (next(2) & 15) === 1 : false;
      p += 2;
      const base = next(baseSize);
      for (let parts = next(2); parts > 0; parts--) {
        p += indexSize;
        const from = base + next(offsetSize), length = Math.min(next(lengthSize), 1 << 17);
        if (item !== id) continue;
        if (inside && !meta.idat) return null;
        const b = inside ? new DataView(d.buffer.slice(meta.idat[0] + from, meta.idat[0] + from + length)) : await read(from, from + length);
        return new DataView(b.buffer, 4 + b.getUint32(0)); // its first number says how far from here the notes start
      }
    }
    return null;
  }
  return { w: turned ? h : w, h: turned ? w : h, turned, notes };
}
