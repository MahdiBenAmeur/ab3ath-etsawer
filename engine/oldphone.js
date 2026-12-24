/* What the scanner (engine/worker.js) misses on iPhones before iOS 16.4. Loaded only there.
 * A stand-in for OffscreenCanvas and createImageBitmap, which those phones do not have inside a worker. The page opens
 * the photos and saves the little JPEGs, because there only a page can; resizing, cropping and turning faces upright
 * happen here, in plain code. Only what the scanner uses. */
'use strict';
(() => {
  let nextId = 1;
  const waiting = new Map();
  const askPage = (msg, transfer = []) => new Promise((res, rej) => { msg.id = nextId++; waiting.set(msg.id, { res, rej }); postMessage(msg, transfer); });
  self.addEventListener('message', (e) => {
    const m = e.data, w = m && m.type === 'page' && waiting.get(m.id);
    if (!w) return;
    waiting.delete(m.id);
    if (m.error) w.rej(new Error(m.error)); else w.res(m);
  });

  class Context {
    constructor(canvas) { this.canvas = canvas; this.fillStyle = '#000'; this.m = [1, 0, 0, 1, 0, 0]; }
    setTransform(a, b, c, d, e, f) { this.m = [a, b, c, d, e, f]; }
    /** fills the whole canvas (the only way the scanner uses it) */
    fillRect() {
      const v = parseInt(this.fillStyle.slice(1, 3), 16) || 0; // greys only: #000, #727272
      const { data } = this.canvas;
      for (let i = 0; i < data.length; i += 4) { data[i] = data[i + 1] = data[i + 2] = v; data[i + 3] = 255; }
    }
    getImageData() { return { data: this.canvas.data }; }
    drawImage(src, ...r) {
      let sx = 0, sy = 0, sw = src.width, sh = src.height, dx, dy, dw, dh;
      if (r.length === 2) [dx, dy, dw, dh] = [r[0], r[1], sw, sh];
      else if (r.length === 4) [dx, dy, dw, dh] = r;
      else [sx, sy, sw, sh, dx, dy, dw, dh] = r;
      const [a, b, c, d, e, f] = this.m, W = this.canvas.width, H = this.canvas.height;
      const out = this.canvas.data, inp = src.data, IW = src.width, IH = src.height;
      // canvas pixel -> photo pixel: undo the transform, then the scaling of the drawn rectangle
      const det = a * d - b * c, kx = sw / dw, ky = sh / dh;
      const ax = d / det * kx, ay = -c / det * kx, a0 = ((c * f - d * e) / det - dx) * kx + sx;
      const bx = -b / det * ky, by = a / det * ky, b0 = ((b * e - a * f) / det - dy) * ky + sy;
      // when shrinking, average several samples per pixel, or thin lines and small faces break up
      const n = Math.max(1, Math.min(8, Math.ceil(Math.max(Math.hypot(ax, bx), Math.hypot(ay, by)) - 0.25)));
      const step = 1 / n, x0 = sx, y0 = sy, x1 = sx + sw, y1 = sy + sh;
      // only the part of the canvas the picture covers
      const xs = [dx, dx + dw, dx, dx + dw].map((x, i) => a * x + c * (i < 2 ? dy : dy + dh) + e);
      const ys = [dx, dx + dw, dx, dx + dw].map((x, i) => b * x + d * (i < 2 ? dy : dy + dh) + f);
      const u0 = Math.max(0, Math.floor(Math.min(...xs))), u1 = Math.min(W, Math.ceil(Math.max(...xs)));
      const v0 = Math.max(0, Math.floor(Math.min(...ys))), v1 = Math.min(H, Math.ceil(Math.max(...ys)));
      for (let v = v0; v < v1; v++) {
        let o = (v * W + u0) * 4;
        for (let u = u0; u < u1; u++, o += 4) {
          let R = 0, G = 0, B = 0, k = 0;
          for (let j = 0; j < n; j++) {
            const vv = v + (j + 0.5) * step;
            for (let i = 0; i < n; i++) {
              const uu = u + (i + 0.5) * step;
              const x = ax * uu + ay * vv + a0, y = bx * uu + by * vv + b0;
              if (x < x0 || y < y0 || x >= x1 || y >= y1) continue;
              if (n > 1) { // averaging already smooths, so the nearest pixel is enough
                const p = (Math.min(IH - 1, Math.max(0, y | 0)) * IW + Math.min(IW - 1, Math.max(0, x | 0))) * 4;
                R += inp[p]; G += inp[p + 1]; B += inp[p + 2];
              } else {
                const px = x - 0.5, py = y - 0.5, fx = Math.floor(px), fy = Math.floor(py), tx = px - fx, ty = py - fy;
                const xa = Math.min(IW - 1, Math.max(0, fx)), xb = Math.min(IW - 1, Math.max(0, fx + 1));
                const ya = Math.min(IH - 1, Math.max(0, fy)) * IW, yb = Math.min(IH - 1, Math.max(0, fy + 1)) * IW;
                const p = (ya + xa) * 4, q = (ya + xb) * 4, r2 = (yb + xa) * 4, s = (yb + xb) * 4;
                const wp = (1 - tx) * (1 - ty), wq = tx * (1 - ty), wr = (1 - tx) * ty, ws = tx * ty;
                R += inp[p] * wp + inp[q] * wq + inp[r2] * wr + inp[s] * ws;
                G += inp[p + 1] * wp + inp[q + 1] * wq + inp[r2 + 1] * wr + inp[s + 1] * ws;
                B += inp[p + 2] * wp + inp[q + 2] * wq + inp[r2 + 2] * wr + inp[s + 2] * ws;
              }
              k++;
            }
          }
          if (!k) continue;
          if (k === n * n) { out[o] = R / k; out[o + 1] = G / k; out[o + 2] = B / k; } else { // the picture's edge: blend with what is there
            const w = k / (n * n);
            out[o] = R / k * w + out[o] * (1 - w); out[o + 1] = G / k * w + out[o + 1] * (1 - w); out[o + 2] = B / k * w + out[o + 2] * (1 - w);
          }
          out[o + 3] = 255;
        }
      }
    }
  }

  self.OffscreenCanvas = class {
    constructor(width, height, data) { this.width = width; this.height = height; this.data = data || new Uint8ClampedArray(width * height * 4); }
    getContext() { return this.ctx || (this.ctx = new Context(this)); }
    async convertToBlob(opts) {
      const copy = this.data.slice();
      return (await askPage({ type: 'encode', w: this.width, h: this.height, data: copy.buffer, mime: opts.type, quality: opts.quality }, [copy.buffer])).blob;
    }
    close() { this.data = null; }
  };
  /** The page opens the photo, turns it the right way up and shrinks it to the size the scanner works at. */
  self.createImageBitmap = async (file) => {
    const r = await askPage({ type: 'decode', file });
    return new self.OffscreenCanvas(r.w, r.h, new Uint8ClampedArray(r.data));
  };
})();
