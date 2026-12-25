// node hidden.mjs <group.js> <folder of fitget.py> <options as JSON, one per variant> ...
// Hides the faces of some people whose group is known and asks where the app puts them by outfit alone. In every round 3 of 10 sightings lose
// their face, and 1 of 7 people lose all of them: those are strangers, whoever gets their photos gets wrong ones.
import fs from 'fs'; import path from 'path'; import { pathToFileURL } from 'url';
const [mod, dir, ...vars] = process.argv.slice(2), { groupPeople, PROFILES } = await import(pathToFileURL(path.resolve(mod)).href);
const only = process.env.SETS && process.env.SETS.split(','), ROUNDS = +(process.env.ROUNDS || 6), COPIES = +(process.env.COPIES || 1);
const rnd = (seed) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
const sets = fs.readdirSync(dir).filter((f) => f.endsWith('.json') && (!only || only.includes(f.slice(0, -5))));
const T = vars.map(() => ({ right: 0, wrong: 0, stranger: 0, alone: 0, strangerAlone: 0, friend: 0, ms: 0, by: {} }));
for (const f of sets) {
  const rows = JSON.parse(fs.readFileSync(path.join(dir, f))).rows; let id = 0; const all = [];
  for (let c = 0; c < COPIES; c++) for (const r of rows) all.push({ id: id++, photoId: r.p + c * 1000, face: r.face && { desc: Float32Array.from(r.face.d), q: r.face.q, score: r.face.s, box: r.face.box }, body: r.body && { emb: Float32Array.from(r.body.e), box: r.body.box, cast: r.body.cast } });
  const label = new Map(); let n = 0;
  for (const g of groupPeople(all, [], PROFILES.mbf)) { const m = g.members.filter((x) => x.face && x.face.q >= 17); if (new Set(m.map((x) => x.photoId)).size >= 3) { for (const x of m) label.set(x.id, n); n++; } }
  for (let round = 0; round < ROUNDS; round++) {
    const next = rnd(round * 7919 + 17), gone = new Set(); for (let k = 0; k < n; k++) if (next() < 1 / 7) gone.add(k);
    const hidden = new Set(); for (const x of all) if (label.has(x.id) && x.body && (gone.has(label.get(x.id)) || next() < 0.3)) hidden.add(x.id);
    const inst = all.filter((x) => !(gone.has(label.get(x.id)) && !x.body)).map((x) => (hidden.has(x.id) ? { ...x, face: null } : x));
    vars.forEach((v, k) => {
      const t0 = performance.now(), G = groupPeople(inst, [], { ...PROFILES.mbf, ...JSON.parse(v) }); T[k].ms += performance.now() - t0;
      const t = T[k], b = (t.by[f] = t.by[f] || [0, 0]);
      for (const g of G) {
        const count = {}; for (const m of g.members) if (m.face && label.has(m.id)) count[label.get(m.id)] = (count[label.get(m.id)] || 0) + 1;
        const who = Object.entries(count).sort((x, y) => y[1] - x[1])[0], named = g.members.some((m) => m.face);
        for (const m of g.members) if (hidden.has(m.id)) { if (g.members.some((x) => x !== m && x.face && x.photoId === m.photoId)) { t.friend++; continue; } const l = label.get(m.id); if (gone.has(l)) { if (named) { t.stranger++; b[1]++; } else t.strangerAlone++; } else if (!named) t.alone++; else if (who && +who[0] === l) { t.right++; b[0]++; } else { t.wrong++; b[1]++; } }
      }
    });
  }
}
vars.forEach((v, k) => { const t = T[k]; console.log(v.padEnd(34), `right ${t.right}, wrong person ${t.wrong}, stranger to somebody ${t.stranger}, not placed ${t.alone} + ${t.strangerAlone} strangers, taken for a friend in the same photo ${t.friend} | ${t.ms.toFixed(0)} ms`); if (process.env.V) console.log('   ', Object.entries(t.by).map(([s, [a, b]]) => `${s.slice(0, -5)} ${a}/${b}`).join(' ')); });
