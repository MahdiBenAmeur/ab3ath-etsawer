/* One scanner's work on a photo, step by step, to see which step a phone hangs on. (lab/steps.html) */
'use strict';
const now = () => performance.now();
onmessage = async ({ data: { me, files, first } }) => {
  const say = (o) => postMessage({ me, ...o });
  for (let n = 0; n < files.length; n++) {
    const f = files[n], t = {}, start = now();
    const step = async (name, fn) => {
      const a = now(), late = setTimeout(() => say({ slow: name, photo: n, after: Math.round(a - start) }), 3000);
      try { return await fn(); } catch (e) { t[name + ' failed'] = String(e && e.message || e).slice(0, 90); return null; } finally { clearTimeout(late); t[name] = Math.round(now() - a); }
    };
    const canvas = async (kind, how) => step('canvas ' + kind, async () => { const c = new OffscreenCanvas(1280, 960), x = c.getContext('2d', how); x.fillRect(0, 0, 5, 5); x.getImageData(0, 0, 1, 1); return c; });
    await step('first bytes', () => f.slice(0, 131072).arrayBuffer());
    await step('all bytes', () => f.arrayBuffer());
    const c = await canvas('cpu', { willReadFrequently: true }), x = c && c.getContext('2d');
    const bitmap = async () => {
      const b = await step('bitmap', () => createImageBitmap(f, { imageOrientation: 'from-image' })); if (!b) return;
      await step('draw bitmap', async () => { x.drawImage(b, 0, 0, 1280, 960); }); await step('read bitmap', async () => x.getImageData(0, 0, 1280, 960)); b.close();
    };
    const decoder = async () => {
      if (typeof ImageDecoder === 'undefined') return;
      const d = await step('new decoder', async () => new ImageDecoder({ data: f.stream(), type: 'image/jpeg', desiredWidth: 1512, desiredHeight: 1134 })); if (!d) return;
      const r = await step('decode', () => d.decode()); if (!r) return;
      t.frame = r.image.format + ' ' + r.image.codedWidth + 'x' + r.image.codedHeight;
      await step('draw frame', async () => { x.drawImage(r.image, 0, 0, 1280, 960); }); await step('read frame', async () => x.getImageData(0, 0, 1280, 960)); r.image.close(); d.close();
    };
    if (first === 'bitmap') { await bitmap(); await decoder(); } else { await decoder(); await bitmap(); }
    await step('save jpeg', () => c.convertToBlob({ type: 'image/jpeg', quality: 0.8 }));
    await canvas('plain', {});
    say({ photo: n, first, total: Math.round(now() - start), t });
  }
  say({ done: true });
};
