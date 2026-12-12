# Night 2 work log: people matching accuracy (ab3ath)

User asleep (from ~02:00, 12 Dec 2026). A cron job (00905633) wakes the agent every 10 minutes with "keep working".
Live: https://mahdibenameur.github.io/ab3ath-etsawer/ . Push to main is approved for Pages.
Commits: user's name only. NEVER a Co-Authored-By line or any Claude attribution (user's global rule).

## What the user wants (their words, condensed)
"Absolute accuracy on the people, by both face and clothes. When we put the pictures in, it shows each
person ONCE, with ALL their pictures: by their face, and by their outfit when the face is not in the
picture. Keep making it better until I come back, never stop. If you get ~100% on the data, get more data."
Also from before: no choices/settings for the user ("the less friction the better"), everything on the phone.

## Test harness (outside git: .claude/eval/, copies in the session scratchpad)
- `extract.py <repo> <dl> <out> sets...`: Python copy of engine/worker.js (YuNet 480, YOLOX, OSNet, face links),
  stores sface/mbf/r50 fingerprints + crops. `HARD=1` makes the "night out" copy (dim+noise, colour cast,
  motion blur, small, jpeg). Needs InsightFace buffalo_s/buffalo_l unzipped in <dl>/s and <dl>/l
  (scratchpad dl/; download approved by the user, 12 Dec).
- `data/` (clean) and `hard/`: inst.json + labels.json (face id -> person; hand-checked from R50 clusters;
  "" = unknown/junk). Body-only instances are NOT labelled yet.
- `node eval.mjs <repo> <dir> <faceKey> '<optsJSON>' <group module>` with SHORT=1 prints
  `dup` (people shown twice in the main list), `missed` (sightings not in the person's main group),
  `wrong` (sightings in someone else's group). V=1 lists every failure. Keys: sface, mbf_none, r50, mbfF, r50F.
- `e2e.py <gpu|cpu> <set> [legacy]`: Playwright run of the real app on localhost:8765 (preview server "ab3ath").
- Cost used for tuning: 3*dup + missed + 3*wrong, summed over clean + hard.

## Scores (faces only, 28 people seen in 2+ photos, 4 sets)
| engine | clean dup/missed/wrong | hard dup/missed/wrong | cost |
|---|---|---|---|
| old SFace (live until 12 Dec) | 0 / 5 / 2 | 6 / 20 / 4 | 61 |
| mbf + new grouping (CPU phones) | 0 / 3 / 1 | 3 / 12 / 2 | 33 |
| r50 + new grouping (GPU phones) | 0 / 0 / 0 | 2 / 6 / 2 | 18 |

## Findings so far
- Faces that split off are mostly dark/noisy (dim party light) or tiny+blurred. Brightening crops does NOT
  help (info is gone). Flip test-time augmentation: no gain. SFace+MBF ensemble: no gain.
- Fingerprint length before normalising (q) predicts usability (corr 0.81 with best genuine match).
  mbf: q<17 rarely matchable -> "weak" faces only attach with a clear winner (attachT .24, margin .12).
- OSNet x0.25 body match on degraded photos is weak (top-1 right 33-62% for weak faces).
- Speed (desktop WebGPU, batch of 4 faces): mbf 26 ms, r50 204 ms; wasm 1 thread: mbf 79/face, r50 ~960/face.

## Ideas queue (next)
1. Label body-only instances (clean set) so outfit matching is measured too (the user cares a lot).
2. Better body model: OSNet x1.0 / OSNet-AIN / CLIP-ReID-ish small models; body crops of face-linked people
   as extra evidence inside face clustering for weak faces (outfit + face combined, same outing).
3. More/harder data: more Wikimedia Commons event sets (parties at night, weddings), PIPA-like albums.
4. Face detector misses (profile / small faces): try YuNet 640 or SCRFD (det_500m in buffalo_s).
5. Use r50 alignment quality: 5-point landmarks from SCRFD may beat YuNet on hard faces.

## Log
- 01:50 Shipped-ready code (not yet pushed): models/r50.* + models/mbf.* replace SFace; worker picks r50 on
  WebGPU, mbf on CPU; group.js PROFILES + weak-face attach; app.js per-model thresholds, saved names store
  faces per model and re-learn from the saved avatar. CPU e2e (party): mbf, legacy SFace person re-learned,
  9 people, no errors, 240 ms/photo.
