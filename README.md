# ab3ath

Pick the photos from a night out. ab3ath works out who is in each one, even people turned
away from the camera, and you send every friend their own photos on WhatsApp.

Everything runs on the phone. Photos and faces are never uploaded.

Live: https://mahdibenameur.github.io/ab3ath-etsawer/

## How it works

All the image work runs in Web Workers (`engine/worker.js`) on
[onnxruntime-web](https://onnxruntime.ai/): one on the phone's GPU (WebGPU) when that works, otherwise up to
four side by side on the CPU (WebAssembly). `engine/scanner.js` picks the way for each phone, hands out the
photos, and moves to a lighter way by itself when something breaks. Which phones were tested, and what went
wrong on them: `PHONES.md`.

| Step | Model | Size | Licence |
|---|---|---|---|
| Find faces + 5 landmarks | SCRFD-500m, InsightFace `det_500m` (buffalo_s), outputs merged into one, int8 per channel | 0.8 MB | InsightFace: non-commercial use only |
| Face fingerprint (512 numbers), phones scanning on the GPU | ArcFace ResNet-50, InsightFace `w600k_r50` (buffalo_l), weights shipped as int8 per channel, rebuilt to fp32 on the phone | 44 MB | InsightFace: non-commercial use only |
| Face fingerprint (512 numbers), phones scanning on the CPU | ArcFace MobileFaceNet, InsightFace `w600k_mbf` (buffalo_s), same packing | 3.5 MB | InsightFace: non-commercial use only |
| Find people | YOLOX-nano (Megvii), int8 per channel | 1.1 MB | Apache-2.0 |
| Body and outfit fingerprint (512 numbers) | OSNet-AIN x1.0, MSMT17 weights (torchreid, ONNX export by mprib), int8 per channel | 2.3 MB | MIT |

Each face is paired with the body it sits on: every face-body pair is scored on how well the face
fits the box's head position, and the best pairs win first (crowds). Grouping (`engine/group.js`):

The phone picks the face model by itself (nobody chooses): the accurate ResNet-50 when it can
scan on the GPU, MobileFaceNet when it scans on the CPU. Saved names keep a fingerprint set per
model; when a phone has none for its model yet, the face in the saved avatar is read again.

1. Faces first, by average-linkage clustering: two groups join only when their faces agree on
   average, so one look-alike cannot drag two people together. Saved people are fixed anchors and
   never merge with each other. Faces the model can barely see (short fingerprint: dark, blurry,
   tiny) or that the face finder was unsure about never start or link groups, and the bar rises as
   faces get blurrier; such a face still joins someone already seen in 2+ photos when one person
   clearly wins.
2. Each person gets an outfit: the average outfit fingerprint of the sightings where their face was
   seen. Two groups with no photo in common whose outfits match and whose faces agree enough are the
   same person split by light or angle, and are joined. A member in clearly different clothes whose
   face also only weakly agrees leaves the group.
3. People seen without a usable face (from behind, from the side) are matched to the best person by
   outfit (their whole outfit and their two closest sightings) when the match is strong and clearly
   beats the runner-up. A second box drawn around someone whose face is already in the photo rides
   along with that person instead of becoming an extra one.
4. One person never appears twice in the same photo.

Faces are what the app remembers between nights (named people are saved on the phone, and only faces
that agree with the rest of their group are saved). Outfits only count within one batch, because
people change clothes; a group whose own outfits disagree (several days) switches the outfit checks off.

Tested on Wikimedia Commons event photos (parties under coloured lights, a wedding, a birthday full of
look-alikes, photo walks), hand-checked, plus copies made dark, blurry and small, and on sets never used
for tuning. Numbers and the full log: `NIGHT.md`.

Speed on a desktop GPU: roughly 250-550 ms per photo depending on how many faces it holds; grouping a
whole night runs once at the end and is cached afterwards.

## Files

- `index.html`, `styles.css`, `app.js`: the app
- `engine/scanner.js`: how this phone scans, the queue of photos, recovery
- `engine/worker.js`: decoding and models, off the main thread
- `engine/oldphone.js`: what iPhones before iOS 16.4 are missing
- `engine/group.js`: who is who
- `engine/copies.js`, `engine/heic.js`, `engine/jpeg.js`: JPEG copies of iPhone photos (HEIC) for sending
- `bench.html`: developer bench (timings per stage, grouping contact sheet)
- `PHONES.md`: which phones and browsers work, how that is tested, and the log of that work
- `OVERNIGHT.md`, `NIGHT.md`: work logs (night 1: engine and design; night 2: matching accuracy)

## Credits

Landing avatars: "Notionists" by Zoish (https://heyzoish.gumroad.com/l/notionists), CC0 1.0, generated with DiceBear.
