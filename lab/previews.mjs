// node lab/previews.mjs <app.js> <folder>: which photos of real cameras show their small picture in ab3ath, and is it a whole JPEG
import fs from 'node:fs'; import path from 'node:path';
const src = fs.readFileSync(process.argv[2], 'utf8').replace(/\r/g, ''), at = src.indexOf('function preview('), end = src.indexOf('\n}\n', at) + 2;
const preview = new Function(`${src.slice(at, end)}; return preview;`)();
const files = fs.readdirSync(process.argv[3], { recursive: true }).map(String).filter((f) => /\.jpe?g$/i.test(f)).sort();
const n = { shown: 0, none: 0, threw: 0 };
for (const f of files) {
  const b = fs.readFileSync(path.join(process.argv[3], f)); let say = 'none';
  try {
    const it = preview(new Uint8Array(b.subarray(0, 70000)).buffer);
    if (it) { const p = Buffer.from(await it.picture.arrayBuffer()); let e = p.length; while (e && p[e - 1] === 0) e--; say = `${p.length} bytes, turned ${it.turn}, ${p[0] === 0xff && p[1] === 0xd8 && p.subarray(e - 2, e).equals(Buffer.from([0xff, 0xd9])) ? 'whole' : 'NO END'}`; n.shown++; } else n.none++;
  } catch (e) { say = 'threw ' + e.message; n.threw++; }
  console.log(f.padEnd(60), String(b.length).padStart(9), say);
}
console.log(files.length, 'photos', JSON.stringify(n));
