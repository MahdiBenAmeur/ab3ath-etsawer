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

1. Faces first. Faces this similar are the same person. Borderline faces are accepted
   only if the outfit agrees too.
2. Then people seen without a usable face (from behind, from the side) are matched by
   outfit, only when the best match clearly beats the runner-up.
3. One person never appears twice in the same photo.

Faces are what the app remembers between nights (named people are saved on the phone).
Outfits only count within one batch, because people change clothes.

## Files

- `index.html`, `styles.css`, `app.js`: the app
- `engine/worker.js`: decoding and models, off the main thread
- `engine/group.js`: who is who
- `bench.html`: developer bench (timings per stage, grouping contact sheet)
- `OVERNIGHT.md`: work log
