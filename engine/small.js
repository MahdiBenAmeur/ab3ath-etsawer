/* The small copy that an iPhone keeps in every photo of its own (HEIC), taken out as a file of its own: a few kilobytes that Safari
 * opens at once, where the photo itself takes a good part of a second. */

/** null: there is none in this file, or it is another kind of file. */
export async function smallHeic(file) {
  let d = new DataView(await file.slice(0, 1 << 17).arrayBuffer());
  const word = (p) => String.fromCharCode(d.getUint8(p), d.getUint8(p + 1), d.getUint8(p + 2), d.getUint8(p + 3));
  if (d.byteLength < 16 || word(4) !== 'ftyp') return null;
  let at = 0;
  for (let i = 0; word(at + 4) !== 'meta'; i++) { const n = d.getUint32(at); if (i > 9 || n < 8 || at + n + 8 > d.byteLength) return null; at += n; }
  const end = at + d.getUint32(at);
  if (end - at > 1 << 22) return null;
  if (end > d.byteLength) d = new DataView(await file.slice(0, end).arrayBuffer());

  const boxes = (from, to) => { const out = []; for (let p = from; p + 8 <= to;) { const n = d.getUint32(p); if (n < 8 || p + n > to) break; out.push({ name: word(p + 4), box: p, from: p + 8, to: p + n }); p += n; } return out; };
  const meta = boxes(at + 12, end), one = (list, name) => list.find((b) => b.name === name);
  const pitm = one(meta, 'pitm'), iref = one(meta, 'iref'), iprp = one(meta, 'iprp'), iloc = one(meta, 'iloc');
  if (!pitm || !iref || !iprp || !iloc) return null;
  let p = 0;
  const next = (bytes) => { let x = 0; for (; bytes > 0; bytes--) x = x * 256 + d.getUint8(p++); return x; };
  // which one is the photo, and which one its small copy
  p = pitm.from + 4; const photo = next(d.getUint8(pitm.from) ? 4 : 2), ids = d.getUint8(iref.from) ? 4 : 2;
  let small = 0;
  for (const r of boxes(iref.from + 4, iref.to)) if (r.name === 'thmb') { p = r.from; const id = next(ids); for (let n = next(2); n > 0; n--) if (next(ids) === photo) small = id; }
  if (!small) return null;
  // what belongs to it: how to decode it, how large it is, how it is turned
  const props = boxes(iprp.from, iprp.to), list = boxes(one(props, 'ipco').from, one(props, 'ipco').to), its = {};
  for (const { from } of props.filter((b) => b.name === 'ipma')) {
    p = from; const long = next(1) > 0, wide = (next(3) & 1) + 1;
    for (let n = next(4); n > 0; n--) { const id = next(long ? 4 : 2), mine = []; for (let k = next(1); k > 0; k--) mine.push(list[(next(wide) & (wide > 1 ? 0x7fff : 0x7f)) - 1]); if (id === small || id === photo) its[id] = mine.filter(Boolean); }
  }
  const turns = (b) => b.name === 'irot' || b.name === 'imir', keep = (its[small] || []).filter((b) => /^(hvcC|ispe|pixi|colr|irot|imir)$/.test(b.name));
  if (!one(keep, 'hvcC') || !one(keep, 'ispe')) return null;
  if (!keep.some(turns)) keep.push(...(its[photo] || []).filter(turns));
  // where its bytes are
  p = iloc.from; const version = next(1); p += 3; const sizes = next(2), size = [sizes >> 12, sizes >> 8 & 15, sizes >> 4 & 15, version ? sizes & 15 : 0], parts = [];
  for (let n = next(version < 2 ? 2 : 4); n > 0; n--) {
    const id = next(version < 2 ? 2 : 4), how = version ? next(2) & 15 : 0; p += 2; const base = next(size[2]);
    for (let k = next(2); k > 0; k--) { p += size[3]; const from = base + next(size[0]), length = next(size[1]); if (id === small) { if (how) return null; parts.push(file.slice(from, from + length)); } }
  }
  const bytes = parts.reduce((s, b) => s + b.size, 0);
  if (!bytes || bytes > 1 << 20) return null;

  // the new file around them
  const num = (x, n) => Array.from({ length: n }, (_, i) => Math.floor(x / 256 ** (n - 1 - i)) & 255), txt = (s) => [...s].map((c) => c.charCodeAt(0));
  const box = (name, ...inside) => { const b = inside.flat(); return [...num(b.length + 8, 4), ...txt(name), ...b]; }, full = [0, 0, 0, 0];
  const copies = keep.map((b) => Array.from(new Uint8Array(d.buffer, b.box, b.to - b.box)));
  const must = (b) => (b.name === 'hvcC' || turns(b) ? 128 : 0); // whoever does not know these cannot show it
  const all = (from) => box('meta', full, box('hdlr', full, full, txt('pict'), num(0, 13)), box('pitm', full, num(1, 2)),
    box('iloc', full, num(0x4400, 2), num(1, 2), num(1, 2), num(0, 2), num(1, 2), num(from, 4), num(bytes, 4)),
    box('iinf', full, num(1, 2), box('infe', [2, 0, 0, 0], num(1, 2), num(0, 2), txt('hvc1'), [0])),
    box('iprp', box('ipco', ...copies), box('ipma', full, num(1, 4), num(1, 2), [keep.length], keep.map((b, i) => must(b) | (i + 1)))));
  const head = box('ftyp', txt('heic'), full, txt('mif1heic')), start = head.length + all(0).length + 8;
  return new Blob([new Uint8Array([...head, ...all(start), ...num(bytes + 8, 4), ...txt('mdat')]), ...parts], { type: 'image/heic' });
}
