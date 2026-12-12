# ab3ath

Pick the photos from a night out. ab3ath works out who is in each one, even people turned
away from the camera, and you send every friend their own photos on WhatsApp.

Everything runs on the phone. Photos and faces are never uploaded.

Live: https://mahdibenameur.github.io/ab3ath-etsawer/

## How it works

All the image work runs in a Web Worker (`engine/worker.js`) on
[onnxruntime-web](https://onnxruntime.ai/) using the phone's GPU (WebGPU) when available,
otherwise the CPU (WebAssembly).

| Step | Model | Size | Licence |
|---|---|---|---|
| Find faces + 5 landmarks | SCRFD-500m, InsightFace `det_500m` (buffalo_s), outputs merged into one | 2.5 MB | InsightFace: non-commercial use only |
| Face fingerprint (512 numbers), phones scanning on the GPU | ArcFace ResNet-50, InsightFace `w600k_r50` (buffalo_l), weights shipped as int8 per channel, rebuilt to fp32 on the phone | 44 MB | InsightFace: non-commercial use only |
| Face fingerprint (512 numbers), phones scanning on the CPU | ArcFace MobileFaceNet, InsightFace `w600k_mbf` (buffalo_s), same packing | 3.5 MB | InsightFace: non-commercial use only |
| Find people | YOLOX-nano (Megvii) | 3.5 MB | Apache-2.0 |
| Body and outfit fingerprint (512 numbers) | OSNet-AIN x1.0, MSMT17 weights (torchreid, ONNX export by mprib), int8 per channel | 2.3 MB | MIT |

Each face is linked to the body it sits on. Grouping (`engine/group.js`):

The phone picks the face model by itself (nobody chooses): the accurate ResNet-50 when it can
scan on the GPU, MobileFaceNet when it scans on the CPU. Saved names keep a fingerprint set per
model; when a phone has none for its model yet, the face in the saved avatar is read again.

On a hand-checked test (216 faces, 28 people seen twice or more, plus the same photos made dim,
blurry, colour-cast and small), the old SFace engine missed 25 photos of known people and showed 6
people twice; ResNet-50 misses 6 and shows 2 twice, with no mistakes at all on the normal photos.
SCRFD (instead of YuNet) finds more faces and lines them up better: nobody is shown twice on
the night-out copy any more.

1. Faces first, by average-linkage clustering: two groups join only when their faces agree
   on average, so one look-alike cannot drag two people together. Saved people are fixed
   anchors and never merge with each other. Each fingerprint's length (before normalising) says
   how much the model could see: faces too dark or blurry to trust (MobileFaceNet only) never
   start or link groups; they join one only when a single person clearly wins.
2. Then people seen without a usable face (from behind, from the side) are matched by
   outfit, only when the match is strong (0.78) and clearly beats the runner-up. On the test
   set a stranger's best wrong match scores around 0.64, the same person around 0.90.
3. One person never appears twice in the same photo.

Faces are what the app remembers between nights (named people are saved on the phone, and
only faces that agree with the rest of their group are saved). Outfits only count within
one batch, because people change clothes.

Speed on a desktop GPU: about 130 ms per photo. The CPU fallback uses 4 threads
(cross-origin isolation set by the service worker): about 260 ms per photo.

## Files

- `index.html`, `styles.css`, `app.js`: the app
- `engine/worker.js`: decoding and models, off the main thread
- `engine/group.js`: who is who
- `bench.html`: developer bench (timings per stage, grouping contact sheet)
- `OVERNIGHT.md`: work log

## Credits

Landing avatars: "Notionists" by Zoish (https://heyzoish.gumroad.com/l/notionists), CC0 1.0, generated with DiceBear.
