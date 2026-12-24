/* Writes a JPEG without the browser's help.
 *
 * For browsers that open a photo and give its pixels, but fail at saving one ("The encoding operation failed"): Safari 27 on a
 * Mac with macOS 26 does that with every way there is to save a canvas. The picture goes through in strips, so a photo of 24
 * megapixels needs no more memory than it already takes. Plain JPEG as every phone reads it, colour at half the resolution.
 *
 * writeJpeg(w, h, strip, quality): strip(top, rows) gives the RGBA pixels of these rows. Returns a Blob. */
'use strict';
const writeJpeg = (() => {
  const ZIGZAG = [0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63];
  /* The tables of the JPEG standard (its appendix K): how coarse each frequency is kept, for brightness and for colour... */
  const COARSE = [
    [16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62, 18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99],
    [17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99, 24, 26, 56, 99, 99, 99, 99, 99, 47, 66, 99, 99, 99, 99, 99, 99].concat(Array(32).fill(99)),
  ];
  /* ...and the codes: how many of each length (1 to 16 bits), then what they stand for. In the long lists the rest comes in order. */
  const every = [0x00, 0xf0]; // "no more in this block", "16 zeros"
  for (let zeros = 0; zeros < 16; zeros++) for (let size = 1; size <= 10; size++) every.push(zeros << 4 | size);
  every.sort((a, b) => a - b);
  const bytes = (hex) => hex.match(/../g).map((x) => parseInt(x, 16)), long = (hex) => { const head = bytes(hex); return head.concat(every.filter((v) => !head.includes(v))); };
  const CODES = [ // brightness: averages, details; colour: averages, details
    [0x00, [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0], bytes('000102030405060708090a0b')],
    [0x10, [0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 125], long('01020300041105122131410613516107227114328191a1082342b1c11552d1f02433627282')],
    [0x01, [0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0], bytes('000102030405060708090a0b')],
    [0x11, [0, 2, 1, 2, 4, 4, 3, 4, 7, 5, 4, 4, 0, 1, 2, 119], long('00010203110405213106124151076171132232810814 4291a1b1c109233352f0156272d10a162434e125f1'.replace(' ', ''))],
  ].map(([id, counts, values]) => {
    const bits = new Uint16Array(256), length = new Uint8Array(256);
    let code = 0, k = 0;
    counts.forEach((n, i) => { for (; n > 0; n--) { bits[values[k]] = code++; length[values[k++]] = i + 1; } code <<= 1; });
    return { id, counts, values, bits, length };
  });
  const SCALE = [1, 1.387039845, 1.306562965, 1.175875602, 1, 0.785694958, 0.541196100, 0.275899379];

  return (w, h, strip, quality) => {
    const q = quality * 100, percent = q < 50 ? 5000 / q : 200 - 2 * q;
    const steps = COARSE.map((t) => t.map((v) => Math.max(1, Math.min(255, Math.floor((v * percent + 50) / 100)))));
    const shrink = steps.map((t) => Float64Array.from(t, (v, i) => 1 / (v * SCALE[i >> 3] * SCALE[i & 7] * 8)));

    const parts = [], SIZE = 1 << 20;
    let out = new Uint8Array(SIZE), at = 0, held = 0, bits = 0;
    const word = (v) => { out[at++] = v >> 8; out[at++] = v & 255; };
    const put = (v, n) => {
      held = held << n | v; bits += n;
      while (bits >= 8) { bits -= 8; const b = held >> bits & 255; out[at++] = b; if (b === 255) out[at++] = 0; }
    };

    /* ---------- one block of 8 by 8 ---------- */
    const d = new Float64Array(64), z = new Int32Array(64), before = [0, 0, 0];
    const line = (i, s) => { // the frequencies of eight values (Arai, Agui and Nakajima's way: few multiplications)
      const v0 = d[i], v1 = d[i + s], v2 = d[i + 2 * s], v3 = d[i + 3 * s], v4 = d[i + 4 * s], v5 = d[i + 5 * s], v6 = d[i + 6 * s], v7 = d[i + 7 * s];
      const a0 = v0 + v7, a7 = v0 - v7, a1 = v1 + v6, a6 = v1 - v6, a2 = v2 + v5, a5 = v2 - v5, a3 = v3 + v4, a4 = v3 - v4;
      const b0 = a0 + a3, b3 = a0 - a3, b1 = a1 + a2, z1 = (a1 - a2 + b3) * 0.707106781;
      d[i] = b0 + b1; d[i + 4 * s] = b0 - b1; d[i + 2 * s] = b3 + z1; d[i + 6 * s] = b3 - z1;
      const c0 = a4 + a5, c1 = (a5 + a6) * 0.707106781, c2 = a6 + a7;
      const z5 = (c0 - c2) * 0.382683433, z2 = 0.541196100 * c0 + z5, z4 = 1.306562965 * c2 + z5, z11 = a7 + c1, z13 = a7 - c1;
      d[i + 5 * s] = z13 + z2; d[i + 3 * s] = z13 - z2; d[i + s] = z11 + z4; d[i + 7 * s] = z11 - z4;
    };
    const block = (from, start, stride, part) => {
      for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) d[y * 8 + x] = from[start + y * stride + x];
      for (let i = 0; i < 64; i += 8) line(i, 1);
      for (let i = 0; i < 8; i++) line(i, 8);
      const color = part ? 1 : 0, less = shrink[color], short = CODES[color * 2], detail = CODES[color * 2 + 1];
      let last = 0;
      for (let i = 0; i < 64; i++) {
        const k = ZIGZAG[i], v = d[k] * less[k], r = v < 0 ? (v - 0.5) | 0 : (v + 0.5) | 0;
        z[i] = r;
        if (r) last = i;
      }
      const step = z[0] - before[part];
      before[part] = z[0];
      let n = 32 - Math.clz32(step < 0 ? -step : step);
      put(short.bits[n], short.length[n]);
      if (n) put(step < 0 ? step + (1 << n) - 1 : step, n);
      let zeros = 0;
      for (let i = 1; i <= last; i++) {
        const v = z[i];
        if (!v) { zeros++; continue; }
        while (zeros > 15) { put(detail.bits[0xf0], detail.length[0xf0]); zeros -= 16; }
        n = 32 - Math.clz32(v < 0 ? -v : v);
        const s = zeros << 4 | n;
        put(detail.bits[s], detail.length[s]);
        put(v < 0 ? v + (1 << n) - 1 : v, n);
        zeros = 0;
      }
      if (last < 63) put(detail.bits[0], detail.length[0]);
    };

    /* ---------- what comes before the picture ---------- */
    word(0xffd8);
    word(0xffe0); word(16); for (const b of [0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]) out[at++] = b; // "JFIF"
    steps.forEach((t, i) => { word(0xffdb); word(67); out[at++] = i; for (const k of ZIGZAG) out[at++] = t[k]; });
    word(0xffc0); word(17); out[at++] = 8; word(h); word(w); out[at++] = 3;
    for (const b of [1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]) out[at++] = b;
    for (const c of CODES) { word(0xffc4); word(19 + c.values.length); out[at++] = c.id; for (const b of c.counts) out[at++] = b; for (const b of c.values) out[at++] = b; }
    word(0xffda); word(12); for (const b of [3, 1, 0x00, 2, 0x11, 3, 0x11, 0, 63, 0]) out[at++] = b;

    /* ---------- the picture, in squares of 16 by 16 ---------- */
    const luma = new Float32Array(256), blue = new Float32Array(64), red = new Float32Array(64), ROWS = 256;
    for (let top = 0; top < h; top += ROWS) {
      const rows = Math.min(ROWS, h - top), px = strip(top, rows);
      for (let my = 0; my < rows; my += 16) {
        for (let mx = 0; mx < w; mx += 16) {
          blue.fill(0); red.fill(0);
          for (let y = 0; y < 16; y++) { // past the edge the last row and column are repeated
            let p = ((my + y < rows ? my + y : rows - 1) * w + mx) * 4;
            const half = (y >> 1) * 8;
            for (let x = 0; x < 16; x++) {
              const r = px[p], g = px[p + 1], b = px[p + 2], c = half + (x >> 1);
              luma[y * 16 + x] = 0.299 * r + 0.587 * g + 0.114 * b - 128;
              blue[c] += -0.042184 * r - 0.082816 * g + 0.125 * b; // a quarter each: four pixels make one
              red[c] += 0.125 * r - 0.104672 * g - 0.020328 * b;
              if (mx + x < w - 1) p += 4;
            }
          }
          block(luma, 0, 16, 0); block(luma, 8, 16, 0); block(luma, 128, 16, 0); block(luma, 136, 16, 0);
          block(blue, 0, 8, 1); block(red, 0, 8, 2);
          if (at > SIZE - 4096) { parts.push(out.slice(0, at)); at = 0; }
        }
      }
    }
    if (bits) put((1 << (8 - bits)) - 1, 8 - bits);
    word(0xffd9);
    parts.push(out.slice(0, at));
    out = null;
    return new Blob(parts, { type: 'image/jpeg' });
  };
})();
