# Overnight work log (ab3ath etsawer)

User is asleep. Goal: keep improving until they come back.
Live: https://mahdibenameur.github.io/ab3ath-etsawer/  Repo: MahdiBenAmeur/ab3ath-etsawer
Commits: user's name only, NEVER a Co-Authored-By line or Claude attribution (user's global rule).
Scheduler: cron job b6d3a5c4 fires every 10 min with "keep working".

## What the user asked for
1. Design: current UI looks bad. Must NOT look AI-made. Lots of animation, truly fluid, no jank.
   Use the installed design skills (design-doctrine, emil-design-eng, apple-design, mobile-native, animate, choreograph...).
2. Test every button for real in a phone-size window (browser pane, mobile preset 375x812).
3. AI: recognise people even without a visible face: body, outfit, person turned sideways.
   Must stay very cheap and very fast ("100x faster"). Everything on the phone, no server.
4. Scan speed: much faster.
5. Download lots of example photos to test with (approved by user).

## Morning summary
- **New design**: rebuilt from scratch, native-iPhone feel (big titles, edge-to-edge rows, bottom action
  button, drag-to-dismiss sheets), warm paper + ink + one orange, Arabic line on home, animated demo,
  no emoji. Light + dark. Contrast measured to WCAG AA.
- **New AI engine** (all on the phone, in a background worker so the UI never stutters):
  faces (YuNet + SFace) AND bodies/outfits (YOLOX-nano + OSNet re-ID). People seen from behind or the
  side are matched by outfit to their face group. Grouping by average-linkage clustering (no chaining).
- **Speed**: ~130 ms per photo on a desktop GPU (first engine this morning: ~2 s per photo cold,
  200-300 ms warm). 49 photos in ~6.5 s. CPU fallback with 4 threads: ~260 ms/photo.
- **First download**: 43 MB -> ~18 MB on the wire (face model weights packed int8, rebuilt on phone).
  After that it is cached and works offline.
- **Safety nets**: GPU fails -> switches to CPU by itself and rescans; scanner crash -> keeps what it
  found; saved names only keep "clean" face samples.
- **New features**: live faces while scanning (friends float to the front), time left, person sheet
  (name, "Is this Amara?" suggestion, leave photos out, press-and-hold preview, merge, not a friend +
  undo), send-to-everyone with a photo peek per friend, "N of M not sent yet" tracking, Add to Home
  Screen tip, settings (strictness slider, photos per share, saved people, copy test report).
- **Not testable here**: real iPhone Safari (WebGPU in workers, speed, share sheet with WhatsApp).
  Please test on the phone and paste the Settings > Copy test report.

## Log
- 02:00 Scheduler set (cron b6d3a5c4). Loaded skills: design-doctrine, emil-design-eng, mobile-native.
- 02:05 Test data (scratchpad/testdata, NOT in repo): Market-1501 re-ID set (same person, several cameras,
  front/back/side), Wikimedia Commons event series (meetup 7, closing party 49 photos).
  Unsplash internal API was blocked by permissions, so not used.
- 02:15 Body/outfit model: OSNet x0.25 trained on MSMT17 (torchreid author's mirror, MIT weights),
  converted to ONNX with my own re-written architecture (strict weight load + torch/ONNX diff 1e-6).
  Market-1501 subset (565 queries vs 7492 gallery, cross-domain):
    colour histogram baseline  rank-1 26.7%  mAP 10.7%
    OSNet x0.25 msmt17 (0.9MB) rank-1 66.5%  mAP 40.4%  4.5 ms/crop CPU
    OSNet x0.5  msmt17 (2.6MB) rank-1 70.3%  mAP 44.3%  7.4 ms/crop CPU
    LibreYOLO osnet_ain weights: rank-1 11% (bad weights, dropped)
  Decision: OSNet x0.25 msmt17.
- 02:25 Faces: YuNet (MIT, 232KB) + SFace (Apache-2.0). Party set: 92 faces -> 8 clean groups.
  SFace int8 is 5x SLOWER than fp32 in onnxruntime-web, so ship fp32 (38MB, cached after first load).
- 02:40 New engine (engine/worker.js) in a Web Worker on onnxruntime-web 1.31.1:
  YuNet faces -> SFace, YOLOX-nano people -> OSNet bodies, faces linked to bodies.
  engine/group.js: faces first, then body-only people matched by outfit with a margin rule.
  Party set (49 photos) per photo, desktop Chrome:
    face-api (old)   ~200-300 ms steady, 2 s first photos
    new, CPU 1 thr   650 ms  (int8 SFace 1780 ms)
    new, WebGPU      270 ms  (faceDetect 97, faceEmbed 59, personDetect 33, bodyEmbed 68)
  Body-only matcher, faces hidden, scored against face identity: top-1 81/87 (93%);
  with margin 0.06: 74 right / 1 wrong. Set bodyT 0.60, margin 0.05.
  Speed ideas next: dynamic input sizes (YuNet 640 -> 320/480), batch SFace, decode at reduced size,
  cross-origin isolation for multi-thread CPU fallback.
- 03:00 UI rebuilt from scratch (index.html, styles.css, app.js). Native-iOS structure: large titles,
  edge-to-edge rows, bottom dock, drag-to-dismiss sheets. Warm paper/ink + one orange accent
  (ink text on orange for contrast). No emoji, lucide-style inline icons. Motion: transform/opacity only,
  custom ease-out curves, stagger on list entry, pop on live faces, sheet drawer curve.
  Screens: home -> scanning (live faces + grid filling) -> results (people list) ; sheets: person,
  send-to-everyone (guided, one tap per friend), settings.
  Tested in phone-size window (note: screenshots need html scale(0.8) hack, DPR 1.25 crop bug in pane):
  scan 49 photos (14 s, WebGPU desktop), name -> saved -> recognised after reload, exclude photo,
  send from sheet, merge, hide + undo, send-to-everyone with send/skip/done, settings: switch, select,
  strictness slider regroups, copy report (fallback added), stop mid-scan, add more photos.
  Bugs fixed: sent-tracking by count -> by photo id ("7 new" after merge), screen swap waited on
  WAAPI onfinish (timer fallback).
- 03:20 Live site bug: GitHub Pages gzips .onnx so content-length < body -> "offset out of bounds".
  Fixed (collect chunks). Added sw.js: app files network-first (no-cache), models + ORT cache-first.
  Bump MODEL_CACHE in sw.js whenever a model file changes! Versioned app/worker URLs (BUILD).
  Note: the embedded test browser refuses service workers on github.io (works on localhost).
- 03:45 Speed, party set, desktop WebGPU, per photo:
    start 270 ms. Concurrent session.run on WebGPU crashes ORT -> sequential only.
    CPU-side work canvas (willReadFrequently): letterbox 23 -> 8 ms.
    YuNet made size-flexible (ONNX dims) + 480 input: 92 vs 93 faces found.
    YuNet 12 outputs merged into 1 (each GPU readback ~4 ms): yunet 57 -> 15 ms.
    SFace batch dim freed, all faces in one run: 43 -> 27 ms.
    osnet warm-up at batch 2,3: 46 -> 29 ms.
    NOW 133 ms/photo (2x). Python CPU reference: YuNet 9 ms -> browser overhead is the cost.
- 04:05 Home: Arabic line + animated demo (cards fly to 3 coloured friends, counts tick). Light + dark checked.
  Contrast measured (node script, WCAG formula): fixed ink-3 (3.26 -> 5.29), accent text (2.79 -> 4.97 via
  --accent-text #B8400F), ok green (3.73 -> 4.82), dark ink-3 (4.32 -> 5.61), focus ring uses accent-text.
  No emoji anywhere (scripted check).
  Sheet drag tested with real pointer drags: long drag closes, short drag snaps back.
- 04:15 sw.js adds COOP/COEP (cross-origin isolation) -> CPU fallback gets 4 threads:
  wasm 1 thread 650 ms/photo -> 4 threads 260 ms/photo. WebGPU stays default (~135-140 ms).
  Hybrid (OSNet on CPU, rest GPU) gave no gain on desktop.
- 04:35 Grouping rework (engine/group.js):
  Found chaining error: greedy max-linkage let the 24-photo woman's group swallow 3 faces of another
  woman, which then split the first woman (24 + 4). Replaced with average-linkage agglomerative
  clustering with cannot-link (same photo) and saved people as fixed anchors (greedy kept as fallback
  above 700 faces). Party set now: 25 (clean), 22, 12, 12, 7, 6 (previously merged wrongly), 4, 4.
  Stable for link thresholds 0.30-0.36; 10-20 ms for 92 faces.
  Body open-set check: same-person outfit score median 0.90 (p10 0.76); stranger's best wrong
  group median 0.64, p90 0.80 -> bodyT 0.60 was letting most strangers in. Now bodyT 0.78, margin 0.06.
  Faceless groups (never facing camera) and one-photo people go under "More people".
  Synthetic node test (2 people x 3 photos, + saved anchor) passes.
- 05:00 SFace had all 174 weights listed as graph inputs (blocks BN folding): stripped -> CPU 80 -> 50 ms
  per batch of 4, GPU sface 27 -> 23 ms. Now 128 ms/photo on desktop WebGPU.
  OSNet input size check (Market subset rank-1): 256x128 0.657, 192x96 0.609, 160x80 0.412 -> keep 256x128.
  Saved-name pollution found: "Amara" was saved when old greedy grouping had 4 faces of another woman in
  her group -> that woman scored 0.92 vs Amara. Now only "core" faces are saved (mean agreement with the
  rest of the group >= max(0.30, median-0.12)); same filter applied to saved people on load.
  After: other woman 0.42, real Amara 0.97.
  New: "Is this Amara?" suggestion chip in person sheet (top-3 face score >= 0.50; strangers max 0.43).
  New: send-to-everyone card shows a fanned peek of the photos about to go (+N).
  Motion: FLIP row reflow after merge/hide/strictness/send, sent pill pop with drawn check, live badge bump.
- 05:15 Stress test: 196 photos (party x4), 368 faces, 120 bodies. Main thread long tasks during the whole
  scan: one 88 ms (grid build) + the final grouping. Grouping 248 -> ~70 ms: cached best partner per row
  in the clustering, body matching samples big groups down to 24 bodies, unrolled dot product.
- 05:45 Photo-walk sets from Commons (walk 11, walk2 45 photos: street photography, smaller faces, backs).
  walk2: clean 10/8/5/4 groups, a photographer seen from behind joined to his face group by outfit.
- 05:55 First-visit download 43 MB -> 15 MB: SFace weights packed as int8 per output channel
  (scripts/pack_weights.py), rebuilt to fp32 in the worker, passed to ORT as externalData.
  29 real faces: original vs packed fingerprints cosine >= 0.9993, pair score change mean 0.002,
  1 of 406 same/different decisions flipped (borderline). Compute stays fp32.
  sw.js: one cache entry per file (versioned URLs were piling up), .q8 cached as a model.
- 06:10 Tried packing YOLOX and OSNet as int8 too: YOLOX scores moved up to 0.71 (45 of 959 cells cross
  the 0.4 bar) -> keep fp32. OSNet fine (cos 0.998) but saves only ~0.5 MB -> not worth it.
  First visit transfer now ~18.5 MB (ORT runtime 6.0, SFace 8.2, YOLOX 3.4, OSNet 0.8, YuNet 0.2).
  Crash safety: if the scanner dies mid-scan (simulated GPU loss), keep scanned photos, show results,
  explain how many were not checked, restart the scanner. Tested: 15 kept -> added the other 34 -> 49.
- 06:25 GPU safety net: if 3 photos fail on WebGPU with none succeeding (decode failures don't count),
  restart on CPU, rescan the batch, remember it for this phone (localStorage forceWasm).
  Settings shows "Try the faster GPU mode again" when switched. Both tested with simulated failures.
- 06:40 Scanning screen: live faces row was wrapping onto new lines and pushing the photo grid down
  mid-scan (layout shift). Now one fixed-height row that scrolls sideways with an edge fade; people seen
  in 2+ photos move to the front (likely friends, not passers-by). Measured grid position stays fixed.
  Decoder now asks for EXIF orientation explicitly (portrait iPhone photos).
- 06:50 12 MP test (16 party photos upscaled to 4032x3024, like iPhone): decode ~117 ms but overlapped
  with the previous photo's analysis (prefetch), wall stays 133 ms/photo. No reduced-size decode needed.
  Dark mode pass on results / person sheet / send sheet: fine.
- 07:00 Live site verified end to end (WebGPU, packed models download 5.8 s, 6 photos at 164 ms each).
  Fixed: a batch where everyone appears once said "Nobody yet"; now "22 people" with the list opened.
  Warm-up per model (desktop GPU): yunet 1.3 s, yolox 2.0 s, sface 1.1 s, osnet 1.7 s; all one-time shader
  compiles, overlapped with picking photos. Concurrent runs crash ORT WebGPU, so no parallel warm-up.
- 07:10 Tested "Photos per WhatsApp share = 10" with a 25-photo person: 10 -> 10 -> 5 -> Sent, labels now
  "15 of 25 not sent yet" / "Send the other 15". Static checks: every element id used exists, every icon
  defined, no stale references. Row buttons get explicit accessible names.
- 07:15 Experiment: outfit bonus inside face clustering (+0.05/+0.10 when outfits match > 0.85).
  No change on party or walk2 -> not kept.
- 07:25 Person sheet: press and hold a photo to see the full photo (lightbox, fade + zoom), tap to close,
  Escape closes. A hold never toggles the photo; a short tap still does. Tested with real pointer events.
- 07:35 Screen wake lock while scanning (Safari 16.4+), released when the scan ends. The embedded test
  browser refuses wake locks (NotAllowedError), so only "refusal is handled, scan unaffected" is verified.
- 07:45 Burst shots: if a photo is nearly identical to the previous one (32x24 grey thumbnail, mean diff
  < 3.5), reuse the previous photo's people instead of running the 4 models (fresh crops + thumbnail).
  Party set: 0 bursts triggered (no true near-duplicates), groups unchanged, 133 ms/photo, no errors.
  Benefit unproven until tested on a real phone camera roll with burst shots.
- STOPPED HERE: usage limit reached. Next ideas: verify burst reuse on real bursts; real iPhone test.
