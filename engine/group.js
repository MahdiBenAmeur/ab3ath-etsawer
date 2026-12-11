/* Grouping: decides which detected people are the same person.
 *
 * Evidence, strongest first:
 *   1. Face fingerprint (SFace, cosine). Works across days, so it is what we remember.
 *   2. Body/outfit fingerprint (OSNet, cosine). Only valid within one outing (people change clothes),
 *      so it is never saved, but it is what catches people seen from behind or from the side.
 * Rule that never bends: one person cannot appear twice in the same photo.
 */

export const DEFAULTS = {
  faceT: 0.40,      // faces this similar are the same person
  faceWeak: 0.30,   // borderline faces need the outfit to agree too
  bodyStrong: 0.68, // outfit agreement needed to rescue a borderline face
  bodyT: 0.60,      // body-only match threshold
  margin: 0.05,     // body-only match must beat the runner-up by this much
  // Tuned on the party set by hiding faces and matching on body alone:
  // margin 0.06 -> 74/87 right, 1 wrong; margin 0.03 -> 78 right, 2 wrong.
};

function dot(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

function maxSim(list, v, cap = 40) {
  let best = -1;
  const start = Math.max(0, list.length - cap);
  for (let i = start; i < list.length; i++) { const s = dot(list[i], v); if (s > best) best = s; }
  return best;
}

/** Mean of the two best matches: steadier than the single best, kinder than the average. */
function top2Sim(list, v) {
  let a = -1, b = -1;
  for (const x of list) {
    const s = dot(x, v);
    if (s > a) { b = a; a = s; } else if (s > b) b = s;
  }
  if (a < 0) return -1;
  return b < 0 ? a : (a + b) / 2;
}

function newGroup(key, personId, faceRefs) {
  return { key, personId, faceRefs: faceRefs || [], faces: [], bodies: [], members: [], photos: new Set() };
}

function join(g, inst) {
  g.members.push(inst);
  g.photos.add(inst.photoId);
  if (inst.face) g.faces.push(inst.face.desc);
  if (inst.body) g.bodies.push(inst.body.emb);
}

/**
 * @param instances [{ id, photoId, face: {desc, box} | null, body: {emb, box} | null }]
 * @param people    saved people [{ id, name, descs: Float32Array[] }]
 */
export function groupPeople(instances, people, opt = {}) {
  const o = { ...DEFAULTS, ...opt };
  const groups = people.map((p) => newGroup('p' + p.id, p.id, p.descs || []));

  const withFace = instances.filter((i) => i.face).sort((a, b) => b.face.box[2] - a.face.box[2]);
  const bodyOnly = instances.filter((i) => !i.face && i.body).sort((a, b) => b.body.box[3] - a.body.box[3]);

  for (const inst of withFace) {
    let best = null, bestS = -1;
    for (const g of groups) {
      if (g.photos.has(inst.photoId)) continue;
      const s = Math.max(maxSim(g.faceRefs, inst.face.desc), maxSim(g.faces, inst.face.desc));
      if (s > bestS) { bestS = s; best = g; }
    }
    let ok = best && bestS >= o.faceT;
    if (!ok && best && bestS >= o.faceWeak && inst.body && best.bodies.length) {
      ok = top2Sim(best.bodies, inst.body.emb) >= o.bodyStrong;
    }
    if (ok) join(best, inst);
    else { const g = newGroup('f' + inst.id, null); join(g, inst); groups.push(g); }
  }

  for (const inst of bodyOnly) {
    let best = null, bestS = -1, second = -1;
    for (const g of groups) {
      if (!g.bodies.length || g.photos.has(inst.photoId)) continue;
      const s = top2Sim(g.bodies, inst.body.emb);
      if (s > bestS) { second = bestS; bestS = s; best = g; } else if (s > second) second = s;
    }
    if (best && bestS >= o.bodyT && bestS - second >= o.margin) join(best, inst);
    else { const g = newGroup('b' + inst.id, null); join(g, inst); groups.push(g); }
  }

  return groups.filter((g) => g.members.length);
}
