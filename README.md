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
| Find faces + 5 landmarks | YuNet (OpenCV Zoo), outputs merged into one | 0.2 MB | MIT |
| Face fingerprint (128 numbers) | SFace (OpenCV Zoo), weights shipped as int8 per channel, rebuilt to fp32 on the phone | 10 MB | Apache-2.0 |
| Find people | YOLOX-nano (Megvii) | 3.5 MB | Apache-2.0 |
| Body and outfit fingerprint (512 numbers) | OSNet x0.25, MSMT17 weights (torchreid) | 0.9 MB | MIT |

Each face is linked to the body it sits on. Grouping (`engine/group.js`):

1. Faces first, by average-linkage clustering: two groups join only when their faces agree
   on average, so one look-alike cannot drag two people together. Saved people are fixed
   anchors and never merge with each other.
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
