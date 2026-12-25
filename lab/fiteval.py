"""fiteval.py <folder> <model.onnx> <set>...: does the outfit alone find the same person in other photos? Faces say who is who."""
import json, os, sys, numpy as np, onnx, onnxruntime as ort
from PIL import Image, ImageOps
D, MODEL, SETS = sys.argv[1], sys.argv[2], sys.argv[3:]
SIZES = [(256, 128), (224, 112), (208, 104), (192, 96), (160, 80)]
o = ort.SessionOptions(); o.intra_op_num_threads = 4; m = onnx.load(MODEL); [setattr(m.graph.input[0].type.tensor_type.shape.dim[k], 'dim_param', n) for k, n in ((0, 'n'), (2, 'h'), (3, 'w'))]; del m.graph.value_info[:]; ses = ort.InferenceSession(m.SerializeToString(), o, providers=['CPUExecutionProvider'])
M, SD = np.array([.485, .456, .406], np.float32), np.array([.229, .224, .225], np.float32)
def embed(crops, hw):
    out = []
    for i in range(0, len(crops), 16):
        x = np.stack([((np.asarray(c.resize((hw[1], hw[0]), Image.BILINEAR), np.float32) / 255 - M) / SD).transpose(2, 0, 1) for c in crops[i:i + 16]])
        out.append(ses.run(None, {'crops': x})[0])
    e = np.concatenate(out); return e / np.linalg.norm(e, axis=1, keepdims=True)
tot = {}
for st in SETS:
    J = json.load(open(f'{D}/{st}.json')); rows = [r for r in J['rows'] if r['face'] and r['body']]
    P = np.array([r['p'] for r in rows]); F = np.array([r['face']['d'] for r in rows]); F /= np.linalg.norm(F, axis=1, keepdims=True); FS = F @ F.T
    # who is who: faces that surely belong together (0.5 and more), joined; "somebody else" only where no face of the two is alike
    lab = np.arange(len(rows))
    for i in range(len(rows)):
        for j in range(i):
            if FS[i, j] > .5 and P[i] != P[j]: lab[lab == lab[i]] = lab[j]
    crops = []; last = None
    for r in rows:
        if last != r['p']:
            im = ImageOps.exif_transpose(Image.open(J['files'][r['p']])).convert('RGB'); s = 1280 / max(im.size); im = im.resize((round(im.width * s), round(im.height * s)), Image.BOX) if s < 1 else im; last = r['p']
        x, y, w, h = r['body']['box']; crops.append(im.crop((round(x), round(y), round(x + w), round(y + h))))
    app = np.array([r['body']['e'] for r in rows])
    for hw in ['app'] + SIZES:
        E = app if hw == 'app' else embed(crops, hw); S = E @ E.T; good = bad = same = sure = wrong80 = n80 = 0; pos, neg = [], []
        for i in range(len(rows)):
            other = P != P[i]; mine = other & (lab == lab[i]); not_ = other & (lab != lab[i]) & (FS[i] < .2)
            if not mine.any() or not not_.any(): continue
            a, b = S[i][mine].max(), S[i][not_].max(); same += 1; good += a > b
            if max(a, b) >= .8: n80 += 1; wrong80 += b >= a
            pos += list(S[i][mine]); neg += list(S[i][not_])
        t = tot.setdefault(str(hw), [0, 0, 0, 0, [], []]); t[0] += same; t[1] += good; t[2] += n80; t[3] += wrong80; t[4] += pos; t[5] += neg
    print(st, len(rows), 'with face and body', flush=True)
for k, (n, g, m, w, p, q) in tot.items():
    p, q = np.array(p), np.array(q); print(f'{k:11} right person first {g}/{n} = {100 * g / n:.1f}% | sure (0.80 and more) {m}, wrong {w} | alike: same {p.mean():.3f} other {q.mean():.3f}, others above 0.80: {100 * (q >= .8).mean():.2f}%, same above 0.80: {100 * (p >= .8).mean():.1f}%')
