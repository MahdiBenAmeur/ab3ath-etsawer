/* Grouping: decides which detected people are the same person.
 *
 * Evidence, strongest first:
 *   1. Face fingerprint (ArcFace ResNet-50 on phones with a usable GPU, MobileFaceNet otherwise; cosine).
 *      Works across days, so it is what we remember.
 *   2. Body/outfit fingerprint (OSNet, cosine). Only valid within one outing (people change clothes),
 *      so it is never saved, but it is what catches people seen from behind or from the side.
 * Rule that never bends: one person cannot appear twice in the same photo.
 */

/* Thresholds per face model (faces found and aligned by SCRFD), tuned on hand-checked test photos:
 * 8 Wikimedia Commons sets (two parties, a birthday, photo walks, a meetup), ~740 faces and 91 people
 * seen without a face, plus copies made dim, blurry, colour-cast and small ("night out").
 * Score = shown twice x3 + photos missed + wrong person x3 (wrong sends hurt most).
 *   faceT        faces this similar are the same person (clustering links at faceT - 0.04)
 *   qCore        fingerprint strength (length before normalising) below which a face is too dark,
 *                blurry or small to identify anyone: it never links groups (it shows up on its own).
 *                Below it, same-person pairs scored ~0.13 while strangers reached 0.46.
 *   qPen, qRef   between qCore and qRef the bar rises by qPen per unit, for the blurrier face of a pair
 *   sMin         faces the finder scored below this are weak too (r50 suite 463 -> 398, wrong 40 -> 18;
 *                neutral for mbf, so off there)
 *   attachT, attachMargin, attachMinPhotos  a weak face still joins a person already seen in
 *                attachMinPhotos+ photos when it matches them (mean of 2 best) by attachT and beats the
 *                runner-up by attachMargin: test suite r50 537 -> 519, normal photos missed 42 -> 26
 *   ofOutfit, ofFace  each person's outfit (mean outfit fingerprint of their face sightings): two groups
 *                with no photo in common merge when outfits agree >= ofOutfit and faces (centroids)
 *                >= ofFace. Test suite r50 529 -> 480, mbf 594 -> 529, no extra wrong matches; it also
 *                caught two people the hand-checked labels had split. Idea from the user.
 *   ejMin, ejCons, ejBody, ejFace  outfit check: in a group of ejMin+ sightings whose outfits agree (>= ejCons),
 *                a member whose clothes differ (< ejBody) and whose face also agrees weakly (< ejFace)
 *                leaves the group. Suite: r50 481 -> 449 (wrong 53 -> 44), mbf 524 -> 515 (wrong 21 -> 16).
 *   suggestT     "Is this Amira?" chip (mean of the 3 best matches)
 *   coreMin      lowest agreement for a face to be saved as a sample of a named person
 * r50 on the test suite: cost 796 -> 537 (wrong 131 -> 49) vs no quality rules; mbf 940 -> 655 (wrong 101 -> 20). */
export const PROFILES = {
  r50: { faceT: 0.34, sMin: 0.6, qCore: 17, qPen: 0.02, qRef: 21, attachT: 0.35, attachMargin: 0.12, attachMinPhotos: 2, ofOutfit: 0.80, ofFace: 0.28, ejMin: 3, ejCons: 0.70, ejBody: 0.70, ejFace: 0.40, suggestT: 0.42, coreMin: 0.22 },
  mbf: { faceT: 0.34, qCore: 15, qPen: 0.02, qRef: 19, attachT: 0.35, attachMargin: 0.12, attachMinPhotos: 2, ofOutfit: 0.80, ofFace: 0.28, ejMin: 3, ejCons: 0.70, ejBody: 0.70, ejFace: 0.40, suggestT: 0.42, coreMin: 0.22 },
};

export const DEFAULTS = {
  ...PROFILES.r50,
  faceWeak: 0.20,   // greedy path only (huge batches): borderline faces need the outfit to agree too
  bodyStrong: 0.82, // outfit agreement needed to rescue a borderline face (greedy path)
  bodyT: 0.76,      // body-only match threshold (OSNet-AIN + outfit profiles; 0.78 -> 0.76: outfit-only right +34, wrong +4 of ~1600)
  margin: 0.06,     // body-only match must beat the runner-up by this much
  // tonight's learned outfits (second chance for people seen without a face; user's idea). Outfit-only test,
  // ~1600 hidden sightings: right 786 -> 866, wrong 26 -> 41; face results unchanged.
  nlMin: 8,         // a person needs this many face-confirmed outfit sightings tonight to be learned
  nlLam: 0.3,       // ridge smoothing
  nlTemp: 10,       // softmax temperature over the ridge scores
  nlP: 0.9,         // the classifier must be this sure ...
  nlRaw: 0.6,       // ... the sighting must score this high for that person (outsiders score low) ...
  nlFloor: 0.62,    // ... the plain outfit similarity must still reach this ...
  nlAgree: true,    // ... and it must agree with the plain best match
  ofPair: 0.72,     // outfit re-join also needs one sighting pair this alike (Dhaka party: 5 wrong -> 0, suite same)
  castT: 0.5,       // body crops whose colour cast (party lights) is above this ...
  castAdd: 0.06,    // ... need this much more outfit agreement
  mergePre: 0.05,   // split-merge skips group pairs whose average faces are below this (same results, ~35% faster)
  // Party set, body crops of people whose face is known: same person scores median 0.90
  // (10th percentile 0.76); a stranger's best wrong match median 0.64, 90th pct 0.80.
  // Wrong sends are worse than misses (one tap to merge), so the bar sits high.
};

function dot(a, b) {
  // unrolled by 4: these vectors are 128 or 512 long, and this is the hottest loop in grouping
  let s0 = 0, s1 = 0, s2 = 0, s3 = 0;
  const n = a.length;
  let i = 0;
  for (; i + 3 < n; i += 4) { s0 += a[i] * b[i]; s1 += a[i + 1] * b[i + 1]; s2 += a[i + 2] * b[i + 2]; s3 += a[i + 3] * b[i + 3]; }
  for (; i < n; i++) s0 += a[i] * b[i];
  return s0 + s1 + s2 + s3;
}

function maxSim(list, v, cap = 40) {
  let best = -1;
  const start = Math.max(0, list.length - cap);
  for (let i = start; i < list.length; i++) { const s = dot(list[i], v); if (s > best) best = s; }
  return best;
}

/** Mean of the two best matches: steadier than the single best, kinder than the average.
 *  Big groups are sampled down to 24 evenly spread bodies (keeps the variety of angles, 4x less work). */
function top2Sim(list, v) {
  let a = -1, b = -1;
  const step = list.length > 24 ? list.length / 24 : 1;
  for (let f = 0; f < list.length; f += step) {
    const s = dot(list[Math.floor(f)], v);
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

const AGGLO_MAX = 1500; // above this many faces fall back to the greedy pass (memory: N^2 floats; 1149 faces: same speed, slightly better)

/**
 * Average-linkage clustering of faces, with one hard rule: two faces from the same photo are
 * never the same person. Two groups merge only when their faces agree on average, so a single
 * lucky look-alike cannot drag one person's group into another's (the greedy "any face matches"
 * rule did exactly that). Saved people take part as fixed anchors and never merge with each other.
 */
function clusterFaces(groups, faces, o) {
  const T = o.linkT != null ? o.linkT : o.faceT - 0.04;
  // clusters: anchors first (saved people), then one per face
  const C = [];
  for (const g of groups) C.push({ g, n: 0, refs: g.faceRefs, photos: new Set(), anchor: true, members: [] });
  for (const f of faces) C.push({ g: null, n: 1, refs: null, photos: new Set([f.photoId]), anchor: false, members: [f] });
  const N = C.length;
  const sim = new Float32Array(N * N).fill(-9);
  const faceToAnchor = (refs, d) => { // average of the 5 best matches against a saved person's samples
    const s = refs.map((r) => dot(r, d)).sort((a, b) => b - a).slice(0, 5);
    return s.length ? s.reduce((x, y) => x + y, 0) / s.length : -9;
  };
  for (let i = 0; i < N; i++) {
    for (let j = i + 1; j < N; j++) {
      const a = C[i], b = C[j];
      let s;
      if (a.anchor && b.anchor) s = -9;
      else if (a.anchor) s = a.refs.length ? faceToAnchor(a.refs, b.members[0].face.desc) : -9;
      else {
        const ma = a.members[0], mb = b.members[0];
        s = mb.photoId === ma.photoId ? -9 : dot(ma.face.desc, mb.face.desc);
        // the blurrier of the two faces sets the bar: below qRef each unit of strength costs qPen
        if (s > -9 && o.qPen && ma.face.q != null && mb.face.q != null) s -= o.qPen * Math.max(0, o.qRef - Math.min(ma.face.q, mb.face.q));
      }
      sim[i * N + j] = s; sim[j * N + i] = s;
    }
  }
  const alive = new Uint8Array(N).fill(1);
  // each row remembers its best partner, so finding the next merge is O(N) instead of O(N^2)
  const bestJ = new Int32Array(N).fill(-1), bestS = new Float32Array(N).fill(-9);
  const rescan = (i) => {
    let bj = -1, bs = -9;
    const row = i * N;
    for (let j = 0; j < N; j++) if (j !== i && alive[j] && sim[row + j] > bs) { bs = sim[row + j]; bj = j; }
    bestJ[i] = bj; bestS[i] = bs;
  };
  for (let i = 0; i < N; i++) rescan(i);
  for (;;) {
    let bi = -1, bs = T;
    for (let i = 0; i < N; i++) if (alive[i] && bestJ[i] >= 0 && bestS[i] >= bs) { bs = bestS[i]; bi = i; }
    if (bi < 0) break;
    let bj = bestJ[bi];
    // keep the anchor (if any) as the survivor
    if (C[bj].anchor) { const t = bi; bi = bj; bj = t; }
    const A = C[bi], B = C[bj];
    const na = Math.max(1, A.n), nb = B.n;
    alive[bj] = 0;
    for (let k = 0; k < N; k++) {
      if (!alive[k] || k === bi) continue;
      const sa = sim[bi * N + k], sb = sim[bj * N + k];
      let s = (sa <= -9 || sb <= -9) ? -9 : (sa * na + sb * nb) / (na + nb); // a forbidden pair stays forbidden
      if (A.anchor && C[k].anchor) s = -9;
      sim[bi * N + k] = s; sim[k * N + bi] = s;
      // keep k's cached best right: its partner may be gone or changed, or bi may now beat it
      if (bestJ[k] === bi || bestJ[k] === bj) rescan(k);
      else if (s > bestS[k]) { bestS[k] = s; bestJ[k] = bi; }
    }
    A.members.push(...B.members); A.n += B.n;
    for (const p of B.photos) A.photos.add(p);
    rescan(bi);
  }
  for (let i = 0; i < N; i++) {
    if (!alive[i]) continue;
    const c = C[i];
    const g = c.g || newGroup('f' + c.members[0].id, null);
    for (const m of c.members) join(g, m);
    if (!c.g) groups.push(g);
  }
}

/** Mean of the k strongest face matches between two groups (k up to 3). */
function linkScore(fa, fb, k = 3) {
  const A = fa.slice(-20), B = fb.slice(-20);
  const top = [];
  for (const a of A) for (const b of B) {
    const s = dot(a, b);
    if (top.length < k) { top.push(s); top.sort((x, y) => x - y); }
    else if (s > top[0]) { top[0] = s; top.sort((x, y) => x - y); }
  }
  return { mean: top.length ? top.reduce((x, y) => x + y, 0) / top.length : -1, n: top.length };
}

/**
 * The greedy pass sees faces one at a time, so one person can end up split in two
 * (a big face seen early, a turned face later). Merge groups whose faces agree strongly
 * and that never share a photo. Two different saved people are never merged.
 */
function mergeSplits(groups, o) {
  let changed = true;
  const cen = new Map(); // average face per group (recomputed when a group changes)
  const centroid = (g, fs) => { let c = cen.get(g); if (!c || c.n !== fs.length) { const v = new Float32Array(fs[0].length); for (const f of fs) for (let i = 0; i < v.length; i++) v[i] += f[i]; c = { v: unit(v), n: fs.length }; cen.set(g, c); } return c.v; };
  while (changed) {
    changed = false;
    for (let i = 0; i < groups.length; i++) {
      const a = groups[i];
      if (!a.members.length) continue;
      for (let j = i + 1; j < groups.length; j++) {
        const b = groups[j];
        if (!b.members.length) continue;
        if (a.personId != null && b.personId != null && a.personId !== b.personId) continue;
        let overlap = false;
        for (const p of b.photos) if (a.photos.has(p)) { overlap = true; break; }
        if (overlap) continue;
        const fa = a.faceRefs.length ? a.faceRefs.concat(a.faces) : a.faces;
        const fb = b.faceRefs.length ? b.faceRefs.concat(b.faces) : b.faces;
        if (!fa.length || !fb.length) continue;
        // two groups whose average faces are far apart cannot have 3 close face pairs: skip the 20x20 check
        if (o.mergePre != null && dot(centroid(a, fa), centroid(b, fb)) < o.mergePre) continue;
        const link = linkScore(fa, fb);
        // with 3+ matching pairs the average may sit a hair under the single-face bar; with fewer, it must clear it
        const bar = link.n >= 3 ? (o.mergeT != null ? o.mergeT : o.faceT - 0.02) : o.faceT;
        if (link.mean < bar) continue;
        for (const m of b.members) { a.members.push(m); a.photos.add(m.photoId); }
        a.faces.push(...b.faces); a.bodies.push(...b.bodies); a.faceRefs = a.faceRefs.concat(b.faceRefs);
        if (a.personId == null) { a.personId = b.personId; a.key = b.key; }
        b.members = []; b.photos = new Set();
        changed = true;
      }
    }
  }
}

/* Each person gets an outfit: the average of the outfit fingerprints of the sightings where their face
 * was seen, and how consistent those are (same clothes all evening -> high). Two groups whose faces are
 * only somewhat alike but whose outfits clearly match are the same person, split by bad light or angle. */
function unit(v) { let n = 0; for (let i = 0; i < v.length; i++) n += v[i] * v[i]; n = Math.sqrt(n) || 1; for (let i = 0; i < v.length; i++) v[i] /= n; return v; }
function outfitOf(g) {
  const bs = g.members.filter((m) => m.face && m.body).map((m) => m.body.emb);
  if (!bs.length) return null;
  const p = new Float32Array(bs[0].length);
  for (const b of bs) for (let i = 0; i < p.length; i++) p[i] += b[i];
  unit(p);
  let c = 0; for (const b of bs) c += dot(b, p);
  return { p, n: bs.length, cons: c / bs.length };
}
function faceCentroid(g, qMin) {
  const fs = g.members.filter((m) => m.face && (m.face.q == null || m.face.q >= qMin)).map((m) => m.face.desc);
  if (!fs.length) return null;
  const c = new Float32Array(fs[0].length);
  for (const f of fs) for (let i = 0; i < c.length; i++) c[i] += f[i];
  return unit(c);
}
function outfitMerge(groups, o) {
  // rounds: score every pair once, merge the best non-overlapping pairs, repeat while anything merged
  for (let round = 0; round < 6; round++) {
    const info = groups.filter((g) => g.members.length).map((g) => ({ g, out: outfitOf(g), fc: faceCentroid(g, o.qCore || 0) }))
      .filter((x) => x.out && x.fc);
    const pairs = [];
    for (let i = 0; i < info.length; i++) for (let j = i + 1; j < info.length; j++) {
      const A = info[i], B = info[j];
      if (A.g.personId != null && B.g.personId != null && A.g.personId !== B.g.personId) continue;
      const fs = dot(A.fc, B.fc);
      if (fs < o.ofFace) continue;
      const os = dot(A.out.p, B.out.p);
      if (os < o.ofOutfit) continue;
      if (o.ofPair != null) { // averages can look alike (two people in dark shirts): one real pair must match well too
        let bp = -1;
        for (const x of A.g.members) if (x.face && x.body) for (const y of B.g.members) if (y.face && y.body) { const v = dot(x.body.emb, y.body.emb); if (v > bp) bp = v; }
        if (bp < o.ofPair) continue;
      }
      let overlap = false; for (const p of B.g.photos) if (A.g.photos.has(p)) { overlap = true; break; }
      if (!overlap) pairs.push([fs + os, A.g, B.g]);
    }
    if (!pairs.length) return;
    pairs.sort((x, y) => y[0] - x[0]);
    const touched = new Set();
    for (const [, a, b] of pairs) {
      if (touched.has(a) || touched.has(b)) continue;
      touched.add(a); touched.add(b);
      for (const m of b.members) { a.members.push(m); a.photos.add(m.photoId); }
      a.faces.push(...b.faces); a.bodies.push(...b.bodies); a.faceRefs = a.faceRefs.concat(b.faceRefs);
      if (a.personId == null) { a.personId = b.personId; a.key = b.key; }
      b.members = []; b.photos = new Set();
    }
  }
}

/* Outfit check on each person: a member wearing clearly different clothes from the rest of the group
 * whose face also only weakly agrees is probably someone else: it leaves the group. */
function outfitEject(groups, o) {
  const out = [];
  for (const g of groups) {
    const mem = g.members.filter((m) => m.face && m.body);
    if (mem.length < o.ejMin || g.personId != null) continue;
    // sums once per group; each member subtracts itself (leave-one-out), O(n) instead of O(n^2)
    const P = new Float32Array(mem[0].body.emb.length), C = new Float32Array(mem[0].face.desc.length);
    for (const x of mem) { for (let i = 0; i < P.length; i++) P[i] += x.body.emb[i]; for (let i = 0; i < C.length; i++) C[i] += x.face.desc[i]; }
    let PP = 0; for (let i = 0; i < P.length; i++) PP += P[i] * P[i];
    for (const m of mem) {
      const p = new Float32Array(P.length), c = new Float32Array(C.length);
      for (let i = 0; i < p.length; i++) p[i] = P[i] - m.body.emb[i];
      for (let i = 0; i < c.length; i++) c[i] = C[i] - m.face.desc[i];
      // mean of others' dot with the unit mean of others = |sum of others| / (n - 1)
      let n2 = 0; for (let i = 0; i < p.length; i++) n2 += p[i] * p[i];
      const cons = Math.sqrt(n2) / (mem.length - 1);
      unit(p); unit(c);
      if (cons < o.ejCons) continue;
      if (dot(m.body.emb, p) < o.ejBody && dot(m.face.desc, c) < o.ejFace) out.push([g, m]);
    }
  }
  for (const [g, m] of out) {
    g.members = g.members.filter((x) => x !== m);
    g.photos = new Set(g.members.map((x) => x.photoId));
    g.faces = g.members.filter((x) => x.face).map((x) => x.face.desc);
    g.bodies = g.members.filter((x) => x.body).map((x) => x.body.emb);
    const n = newGroup('f' + m.id, null); join(n, m); groups.push(n);
  }
  return out.length;
}


/* Tonight's outfits, learned (the user's idea, tested): everyone the faces identified in nlMin+ photos with an
 * outfit is a known person tonight. A ridge-regression classifier (one maths step, no training rounds) learns
 * which outfit differences tell these people apart tonight. It gives a faceless sighting a second chance when
 * today's rule says no: the classifier must be sure (>= nlP) and the plain outfit similarity to that person
 * must still pass nlFloor, so strangers stay out. Never saved; rebuilt for every scan. */
function nightOutfits(groups, o) {
  const cls = groups.filter((g) => g.members.filter((m) => m.face && m.body).length >= o.nlMin);
  if (cls.length < 2) return null;
  const X = [], Yi = [];
  cls.forEach((g, ci) => { for (const m of g.members) if (m.face && m.body) { X.push(m.body.emb); Yi.push(ci); } });
  const n = X.length, d = X[0].length, C = cls.length;
  const mu = new Float64Array(d); for (const x of X) for (let i = 0; i < d; i++) mu[i] += x[i] / n;
  const ybar = new Float64Array(C); for (const c of Yi) ybar[c] += 1 / n;
  const A = new Float64Array(d * d), B = new Float64Array(d * C), xc = new Float64Array(d);
  for (let k = 0; k < n; k++) {
    const x = X[k];
    for (let i = 0; i < d; i++) xc[i] = x[i] - mu[i];
    for (let i = 0; i < d; i++) {
      const xi = xc[i], row = i * d, rb = i * C;
      for (let j = i; j < d; j++) A[row + j] += xi * xc[j];
      for (let c = 0; c < C; c++) B[rb + c] += xi * ((Yi[k] === c ? 1 : 0) - ybar[c]);
    }
  }
  for (let i = 0; i < d; i++) { for (let j = 0; j < i; j++) A[i * d + j] = A[j * d + i]; A[i * d + i] += o.nlLam; }
  for (let j = 0; j < d; j++) { // Cholesky, lower triangle in place
    let s = A[j * d + j];
    for (let k = 0; k < j; k++) s -= A[j * d + k] * A[j * d + k];
    const l = Math.sqrt(Math.max(s, 1e-12)); A[j * d + j] = l;
    for (let i = j + 1; i < d; i++) { let t = A[i * d + j]; for (let k = 0; k < j; k++) t -= A[i * d + k] * A[j * d + k]; A[i * d + j] = t / l; }
  }
  const W = new Float64Array(d * C), z = new Float64Array(d);
  for (let c = 0; c < C; c++) {
    for (let i = 0; i < d; i++) { let s = B[i * C + c]; for (let k = 0; k < i; k++) s -= A[i * d + k] * z[k]; z[i] = s / A[i * d + i]; }
    for (let i = d - 1; i >= 0; i--) { let s = z[i]; for (let k = i + 1; k < d; k++) s -= A[k * d + i] * W[k * C + c]; W[i * C + c] = s / A[i * d + i]; }
  }
  return (x) => {
    const zc = Float64Array.from(ybar);
    for (let i = 0; i < d; i++) { const v = x[i] - mu[i], r = i * C; for (let c = 0; c < C; c++) zc[c] += v * W[r + c]; }
    let raw = -Infinity, rb = 0; for (let c = 0; c < C; c++) if (zc[c] > raw) { raw = zc[c]; rb = c; }
    let mx = -Infinity; for (let c = 0; c < C; c++) { zc[c] *= o.nlTemp; if (zc[c] > mx) mx = zc[c]; }
    let sum = 0, bi = 0; for (let c = 0; c < C; c++) { zc[c] = Math.exp(zc[c] - mx); sum += zc[c]; if (zc[c] > zc[bi]) bi = c; }
    return { g: cls[bi], p: zc[bi] / sum, raw };
  };
}

/** best and runner-up group for one face: mean of its 2 best matches in each group (no shared photo) */
function rankGroups(groups, inst, minPhotos = 1) {
  let best = null, bs = -9, second = -9;
  for (const g of groups) {
    if (!g.members.length || g.photos.has(inst.photoId)) continue;
    if (g.photos.size < minPhotos && g.personId == null) continue; // only someone already seen in several photos
    const refs = g.faceRefs.length ? g.faceRefs.concat(g.faces) : g.faces;
    if (!refs.length) continue;
    let a = -9, b = -9;
    for (const r of refs) { const s = dot(r, inst.face.desc); if (s > a) { b = a; a = s; } else if (s > b) b = s; }
    const s = b > -9 ? (a + b) / 2 : a;
    if (s > bs) { second = bs; bs = s; best = g; } else if (s > second) second = s;
  }
  return { best, bs, second };
}

/** The person detector sometimes draws a second box around someone whose face was already found
 *  in the same photo (a person holding a frame, a hug, two overlapping boxes). That box is not a new
 *  person: it belongs to whoever owns the face in its head area, or the body box it mostly repeats.
 *  Test photos: 9 of 20 "faceless" sightings of known people were such duplicates. */
function boxIou(a, b) {
  const iw = Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]));
  const ih = Math.max(0, Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]));
  const i = iw * ih;
  return i / (a[2] * a[3] + b[2] * b[3] - i);
}
function duplicateOf(inst, samePhoto) {
  const [x, y, w, h] = inst.body.box;
  for (const o of samePhoto) {
    if (o === inst || !o.face) continue;
    const f = o.face.box, fx = f[0] + f[2] / 2, fy = f[1] + f[3] / 2;
    if (fx > x + w * 0.15 && fx < x + w * 0.85 && fy > y - f[3] * 0.3 && fy < y + h * 0.35 && f[2] > w * 0.12) return o;
  }
  let best = null, bs = 0.5;
  for (const o of samePhoto) {
    if (o === inst || !o.body) continue;
    const s = boxIou(o.body.box, inst.body.box);
    if (s >= bs) { bs = s; best = o; }
  }
  return best;
}

/**
 * @param instances [{ id, photoId, face: {desc, box, q} | null, body: {emb, box} | null }]
 * @param people    saved people [{ id, name, descs: Float32Array[] }]
 */
export function groupPeople(instances, people, opt = {}) {
  const o = { ...DEFAULTS, ...opt };
  const groups = people.map((p) => newGroup('p' + p.id, p.id, p.descs || []));
  const qMin = o.qCore != null ? o.qCore : -1;
  const withFace = instances.filter((i) => i.face).sort((a, b) => b.face.box[2] - a.face.box[2]);
  // weak: too blurry/dark (fingerprint strength) or a face the finder itself was unsure about (sMin)
  const good = (i) => (i.face.q == null || i.face.q >= qMin) && !(o.sMin && i.face.score != null && i.face.score < o.sMin);
  const core = withFace.filter(good);
  const weak = withFace.filter((i) => !good(i));
  const byPhoto = new Map();
  for (const i of instances) { if (!byPhoto.has(i.photoId)) byPhoto.set(i.photoId, []); byPhoto.get(i.photoId).push(i); }
  const dupes = [];
  const bodyOnly = [];
  for (const i of instances) {
    if (i.face || !i.body) continue;
    const owner = duplicateOf(i, byPhoto.get(i.photoId));
    if (owner) dupes.push([i, owner]); else bodyOnly.push(i);
  }
  bodyOnly.sort((a, b) => b.body.box[3] - a.body.box[3]);

  if (core.length <= AGGLO_MAX) {
    clusterFaces(groups, core, o);
  } else for (const inst of core) { // huge batch: greedy, one face at a time (speed)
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
  mergeSplits(groups, o);

  // too dark or blurry to trust: joins a group only where one person clearly wins, else stands alone
  for (const inst of weak) {
    const { best, bs, second } = o.attachT != null ? rankGroups(groups, inst, o.attachMinPhotos || 1) : {};
    if (best && bs >= o.attachT && bs - second >= o.attachMargin) join(best, inst);
    else { const g = newGroup('f' + inst.id, null); join(g, inst); groups.push(g); }
  }

  if (o.ejBody != null) outfitEject(groups, o);
  if (o.ofOutfit != null) outfitMerge(groups, o);

  // seen without a face: compare with each person's outfit as a whole as well as their 2 closest sightings
  // (one-evening test sets, faces hidden: right 505 -> 535 of 1386, wrong 12 -> 13)
  const protos = new Map();
  for (const g of groups) { const x = outfitOf(g); if (x) protos.set(g, x); }
  const night = o.nlP != null ? nightOutfits(groups, o) : null;
  // Only outfits whose face was seen count, not the ones added here one after the other: a first mistake used to pull in more of them
  // (31 photo sets, faces hidden, lab/hidden.mjs: wrong 661 -> 564, right 4343 -> 4315)
  const seen = new Map(groups.map((g) => [g, g.bodies.slice()]));
  for (const inst of bodyOnly) {
    let best = null, bestS = -1, second = -1;
    const sOf = new Map();
    for (const g of groups) {
      const outfits = seen.get(g) || g.bodies; // somebody whose face nobody has seen: all there is
      if (!outfits.length || g.photos.has(inst.photoId)) continue;
      const pr = protos.get(g), near = top2Sim(outfits, inst.body.emb);
      const s = pr ? Math.max(near, dot(pr.p, inst.body.emb)) : near;
      sOf.set(g, s);
      if (s > bestS) { second = bestS; bestS = s; best = g; } else if (s > second) second = s;
    }
    // under strong coloured party light different outfits look alike: a cast crop needs a clearer match
    // (coloured-light party never used for tuning: outfit-only wrong 5 -> 3 of 94, right unchanged)
    const bar = o.bodyT + (o.castT != null && inst.body.cast != null && inst.body.cast > o.castT ? o.castAdd : 0);
    if (best && bestS >= bar && bestS - second >= o.margin) { join(best, inst); continue; }
    if (night) { // second chance: tonight's learned outfits
      const r = night(inst.body.emb);
      const agree = !o.nlAgree || r.g === best;
      if (agree && (o.nlRaw == null || r.raw >= o.nlRaw) && r.p >= o.nlP && !r.g.photos.has(inst.photoId) && (sOf.get(r.g) ?? -1) >= o.nlFloor) { join(r.g, inst); continue; }
    }
    { const g = newGroup('b' + inst.id, null); join(g, inst); groups.push(g); }
  }
  // duplicates ride along with their owner (same photo, so nobody gets a photo they would not get anyway)
  for (const [i, owner] of dupes) {
    const g = groups.find((x) => x.members.includes(owner));
    if (g) { g.members.push(i); if (i.body) g.bodies.push(i.body.emb); }
  }
  return groups.filter((g) => g.members.length);
}
