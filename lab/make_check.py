"""Makes models/check.json: what each model must answer for a fixed test pattern, computed on a PC's CPU.
The app runs the same pattern while it warms up; a phone whose graphics chip gives other numbers scans on its CPU instead.
Usage: python lab/make_check.py <app folder>"""
import json, os, struct, sys, tempfile
import numpy as np, onnx, onnxruntime as ort
app = sys.argv[1]
ort.set_default_logger_severity(3)

def pattern(c, h, w, phase, lo, hi):
    """Smooth waves, a little different per channel and per row of a batch. engine/worker.js pattern() is the same formula."""
    y, x = np.mgrid[0:h, 0:w].astype(np.float64)
    out = np.empty((c, h, w), np.float32)
    for k in range(c):
        v = np.sin(x * 0.11 + y * 0.03 + k + phase) * np.cos(y * 0.07 - x * 0.02 - k * 0.5 + phase)
        out[k] = lo + (v + 1) / 2 * (hi - lo)
    return out

def unpack(q8):
    b = open(q8, 'rb').read(); hl = struct.unpack('<I', b[:4])[0]; hdr = json.loads(b[4:4 + hl])
    base = 4 + hl + ((4 - (4 + hl) % 4) % 4); out = np.zeros(hdr['total'] // 4, np.float32)
    for t in hdr['t']:
        o, n, p = t['o'] // 4, t['n'], base + t['p']
        if t['t'] == 'f32': out[o:o + n] = np.frombuffer(b, np.float32, n, p); continue
        c = t['c']; per = n // c
        sc = np.frombuffer(b, np.float32, c, p); q = np.frombuffer(b, np.int8, n, p + 4 * c).astype(np.float32)
        out[o:o + n] = (q.reshape(c, per) * sc[:, None]).ravel()
    return out

def run(name, x, ext=None):
    d = tempfile.mkdtemp(); f = os.path.join(d, name + '.onnx')
    onnx.save(onnx.load(f'{app}/models/{name}.onnx', load_external_data=False), f)
    if ext: unpack(f'{app}/models/{name}.q8').tofile(os.path.join(d, ext))
    s = ort.InferenceSession(f, providers=['CPUExecutionProvider'])
    return s.run(None, {s.get_inputs()[0].name: x})[0]

def sample(a, step):
    """Every step-th number of each row of the batch (the steps share no factor with the row layouts, so every column is seen)."""
    return dict(step=step, rows=[[float(f'{v:.4g}') for v in np.asarray(r, np.float64).ravel()[::step]] for r in a])

out = {}
out['det'] = sample(run('scrfd', pattern(3, 640, 640, 0, -1, 1)[None])[None], 631)
out['yolox'] = sample(run('yolox_nano', pattern(3, 416, 416, 0, 0, 255)[None]), 757)
for m in ('r50', 'mbf'):
    out[m] = sample(run(m, np.stack([pattern(3, 112, 112, p, -1, 1) for p in (0, 1, 2)]), m + '.weights'), 3)
out['osnet'] = sample(run('osnet_ain', np.stack([pattern(3, 256, 128, p, -2, 2) for p in (0, 1, 2)]), 'osnet_ain.weights'), 3)
json.dump(out, open(f'{app}/models/check.json', 'w'), separators=(',', ':'))
print('check.json', os.path.getsize(f'{app}/models/check.json'), 'bytes;', {k: (len(v['rows']), len(v['rows'][0]), v['rows'][0][:3]) for k, v in out.items()})
