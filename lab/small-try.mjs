// node small-try.mjs <small.mjs> <out folder> <file.heic> ...: takes the small copy out of each
import fs from 'node:fs'; import path from 'node:path'; import { pathToFileURL } from 'node:url';
const { smallHeic } = await import(pathToFileURL(process.argv[2]));
process.argv.slice(4).forEach(async (f, i) => {
  const b = fs.readFileSync(f), t = performance.now(); let say = 'none in it';
  try { const s = await smallHeic(new Blob([b])); if (s) { fs.writeFileSync(path.join(process.argv[3], `${i}.heic`), Buffer.from(await s.arrayBuffer())); say = `${s.size} bytes`; } } catch (e) { say = 'threw ' + e.message; }
  console.log(i, path.basename(f), b.length, say, Math.round((performance.now() - t) * 10) / 10 + ' ms');
});
