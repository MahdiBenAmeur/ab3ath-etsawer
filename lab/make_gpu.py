"""Makes models/gpu.json: the steps of each model for the app's own graphics engine (engine/gpu.js).

    python lab/make_gpu.py <app folder>

It holds no weights, only where they are in the files the app already has (the .onnx of the two finders, the .q8 packs of
the two fingerprint models). Steps that belong together are joined (conv + activation + add), so the phone does fewer
rounds. The answers each model must give for a test picture go in too: a phone whose graphics chip miscounts is caught.

Tensors are [channels, height, width]. A step is a list of fields, see STEP below and Net.build in engine/gpu.js.
"""
import json, os, struct, sys, tempfile
import numpy as np, onnx, onnxruntime as ort
from onnx import numpy_helper, helper
app = sys.argv[1]
ort.set_default_logger_severity(3)


class Weights:
    """Finds a weight inside the files the phone downloads: ['f', byte offset, count] or ['i', byte offset, count, channels]
    (int8: channels x f32 scales, then the bytes) in the .q8 pack, ['g', byte offset, count] in the .onnx."""
    def __init__(self, name):
        self.raw = open(f'{app}/models/{name}.onnx', 'rb').read()
        self.model = onnx.load(f'{app}/models/{name}.onnx', load_external_data=False)
        self.init = {t.name: t for t in self.model.graph.initializer}
        self.table, self.index = [], {}
        q8 = f'{app}/models/{name}.q8'; self.pack = None
        if os.path.exists(q8):
            b = open(q8, 'rb').read(); hl = struct.unpack('<I', b[:4])[0]; hdr = json.loads(b[4:4 + hl])
            self.base = 4 + hl + ((4 - (4 + hl) % 4) % 4); self.pack = {t['o']: t for t in hdr['t']}; 

    def dims(self, n): return list(self.init[n].dims)

    def ref(self, n):
        if n in self.index: return self.index[n]
        t = self.init[n]; count = int(np.prod(t.dims)) if t.dims else 1
        ext = {e.key: e.value for e in t.external_data}
        if ext:
            p = self.pack[int(ext.get('offset', 0))]; assert p['n'] == count, (n, p, count)
            r = ['f', self.base + p['p'], count] if p['t'] == 'f32' else ['i', self.base + p['p'], count, p['c']]
        else:
            data = numpy_helper.to_array(t).astype('<f4').tobytes()
            at = self.raw.find(data)
            assert at >= 0, f'{n} {list(t.dims)} is not in {name}.onnx'
            r = ['g', at, count]
        self.table.append(r); self.index[n] = len(self.table) - 1
        return self.index[n]


def convert(name, shape, outputs=None, small=None):
    """outputs: {onnx tensor: tag} to stop at. small: {conv output: channels to keep}"""
    W = Weights(name); g = W.model.graph
    cons = {}
    for n in g.node:
        for i in n.input: cons.setdefault(i, []).append(n)
    attr = lambda n: {a.name: helper.get_attribute_value(a) for a in n.attribute}
    T, val, steps, skip = [], {}, [], set()  # tensors, onnx name -> tensor id, steps, nodes already joined to an earlier one
    pre = {}                                 # output of a batch norm -> (tensor, [scale, shift, mean, var], eps): done while reading
    def tensor(c, h, w): T.append([int(c), int(h), int(w)]); return len(T) - 1
    inp = [i.name for i in g.input if i.name not in W.init][0]
    val[inp] = tensor(*shape)
    outputs = outputs or {}

    def follow(out, step):
        """Joins what comes after: activation, add. Returns the onnx name of the result."""
        while out not in outputs:
            c = cons.get(out, [])
            if len(c) == 2 and {x.op_type for x in c} == {'Sigmoid', 'Mul'} and not step.get('act') and not step.get('add'):
                sg = next(x for x in c if x.op_type == 'Sigmoid'); mu = next(x for x in c if x.op_type == 'Mul')
                if sg.output[0] in mu.input: step['act'] = 'silu'; skip.update((id(sg), id(mu))); out = mu.output[0]; continue
            if len(c) != 1: break
            n = c[0]
            if n.op_type in ('Relu', 'Sigmoid', 'PRelu') and not step.get('act') and 'add' not in step or (n.op_type == 'Relu' and not step.get('act')):
                step['act'] = n.op_type.lower()
                if n.op_type == 'PRelu': step['slope'] = W.ref(n.input[1])
                skip.add(id(n)); out = n.output[0]; continue
            if n.op_type == 'Add' and 'add' not in step:
                other = [i for i in n.input if i != out]
                if len(other) == 1 and other[0] in val:
                    step['add'] = val[other[0]]; step['first'] = 0 if step.get('act') else 1  # first: add, then activation
                    skip.add(id(n)); out = n.output[0]; continue
            break
        return out

    for n in g.node:
        if id(n) in skip: continue
        a, op, x = attr(n), n.op_type, n.input[0] if n.input else ''
        if op == 'BatchNormalization':
            pre[n.output[0]] = (val[x], [W.ref(i) for i in n.input[1:5]], a.get('epsilon', 1e-5)); continue
        if op == 'Flatten':
            if x in pre: pre[n.output[0]] = pre[x]
            else: val[n.output[0]] = val[x]
            continue
        if op == 'Reshape' and x in val and T[val[x]][1:] == [1, 1]: val[n.output[0]] = val[x]; continue
        if op in ('Conv', 'Gemm'):
            if x not in val and x not in pre: continue
            st = {'op': 'conv'}
            if x in pre: st['x'], st['pre'], st['eps'] = pre[x]
            else: st['x'] = val[x]
            ci, hi, wi = T[st['x']]; d = W.dims(n.input[1]); co = d[0]
            if op == 'Gemm':
                assert d[1] == ci * hi * wi and hi == wi, (d, T[st['x']])
                st.update(k=hi, s=1, p=0, dw=0); h = w = 1
            else:
                k, s, p = a['kernel_shape'][0], a['strides'][0], a['pads'][0]
                assert len(set(a['pads'])) == 1 and a.get('dilations', [1, 1]) == [1, 1] and a.get('group', 1) in (1, ci)
                st.update(k=k, s=s, p=p, dw=int(a.get('group', 1) != 1)); h, w = (hi + 2 * p - k) // s + 1, (wi + 2 * p - k) // s + 1
            st['w'] = W.ref(n.input[1])
            if len(n.input) > 2: st['b'] = W.ref(n.input[2])
            out = n.output[0]
            if small and out in small: co = small[out]
            c = cons.get(out, [])
            if op == 'Gemm' and len(c) == 1 and c[0].op_type == 'BatchNormalization':  # joined into weights and bias when loading
                st['bn'] = [W.ref(i) for i in c[0].input[1:5]]; st['bneps'] = attr(c[0]).get('epsilon', 1e-5); skip.add(id(c[0])); out = c[0].output[0]
            out = follow(out, st); st['y'] = val[out] = tensor(co, h, w); steps.append(st)
        elif op == 'InstanceNormalization':
            st = {'op': 'inorm', 'x': val[x], 'w': W.ref(n.input[1]), 'b': W.ref(n.input[2]), 'eps': a.get('epsilon', 1e-5)}
            out = follow(n.output[0], st); st['y'] = val[out] = tensor(*T[val[x]]); steps.append(st)
        elif op == 'GlobalAveragePool':
            st = {'op': 'gap', 'x': val[x], 'y': tensor(T[val[x]][0], 1, 1)}; val[n.output[0]] = st['y']; steps.append(st)
        elif op in ('MaxPool', 'AveragePool'):
            k, s, p = a['kernel_shape'][0], a['strides'][0], a['pads'][0]; c, h, w = T[val[x]]
            st = {'op': 'pool', 'max': int(op == 'MaxPool'), 'x': val[x], 'k': k, 's': s, 'p': p, 'y': tensor(c, (h + 2 * p - k) // s + 1, (w + 2 * p - k) // s + 1)}
            val[n.output[0]] = st['y']; steps.append(st)
        elif op == 'Resize':
            c, h, w = T[val[x]]; st = {'op': 'up', 'x': val[x]}
            out = follow(n.output[0], st); st['y'] = val[out] = tensor(c, h * 2, w * 2); steps.append(st)
        elif op == 'Mul':  # features x their gate
            i, j = [val[v] for v in n.input]
            if T[i][1:] == [1, 1]: i, j = j, i
            st = {'op': 'gate', 'x': i, 'g': j}
            out = follow(n.output[0], st); st['y'] = val[out] = tensor(*T[i]); steps.append(st)
        elif op == 'Concat' and a['axis'] == 1 and all(i in val for i in n.input):
            ids = [val[i] for i in n.input]; assert all(T[i][0] % 4 == 0 for i in ids)
            st = {'op': 'cat', 'xs': ids, 'y': tensor(sum(T[i][0] for i in ids), *T[ids[0]][1:])}; val[n.output[0]] = st['y']; steps.append(st)
        elif op == 'Concat' and name == 'yolox_nano' and not steps:
            val[n.output[0]] = val[inp]  # the engine hands the picture over already folded into 12 channels
        elif op == 'Add' and all(i in val for i in n.input):
            raise SystemExit(f'{name}: an add that belongs to nothing: {n.input}')
        elif op not in ('Shape', 'Gather', 'Unsqueeze', 'Slice', 'Constant', 'Concat', 'Transpose', 'Reshape', 'Sigmoid'):
            raise SystemExit(f'{name}: cannot convert {op}')
    return W, T, steps, val


def rgba(h, w, phase=0):
    """The test picture. engine/gpu.js testPicture() is the same formula."""
    y, x = np.mgrid[0:h, 0:w].astype(np.float64); out = np.full((h, w, 4), 255, np.uint8)
    for c in range(3):
        out[..., c] = np.floor(127.5 + 127.4 * np.sin(x * 0.11 + y * 0.03 + c + phase) * np.cos(y * 0.07 - x * 0.02 - c * 0.5 + phase))
    return out


def reference(name, x, ext=None):
    d = tempfile.mkdtemp(); f = os.path.join(d, name + '.onnx')
    onnx.save(onnx.load(f'{app}/models/{name}.onnx', load_external_data=False), f)
    if ext:
        b = open(f'{app}/models/{name}.q8', 'rb').read(); hl = struct.unpack('<I', b[:4])[0]; hdr = json.loads(b[4:4 + hl])
        base = 4 + hl + ((4 - (4 + hl) % 4) % 4); out = np.zeros(hdr['total'] // 4, np.float32)
        for t in hdr['t']:
            o, n, p = t['o'] // 4, t['n'], base + t['p']
            if t['t'] == 'f32': out[o:o + n] = np.frombuffer(b, np.float32, n, p); continue
            c = t['c']; out[o:o + n] = (np.frombuffer(b, np.int8, n, p + 4 * c).astype(np.float32).reshape(c, -1) * np.frombuffer(b, np.float32, c, p)[:, None]).ravel()
        out.tofile(os.path.join(d, ext))
    s = ort.InferenceSession(f, providers=['CPUExecutionProvider'])
    return s.run(None, {s.get_inputs()[0].name: x.astype(np.float32)})[0]


def sample(rows, step): return {'step': step, 'rows': [[float(f'{v:.4g}') for v in np.asarray(r, np.float64).ravel()[::step]] for r in rows]}
chw = lambda im: im[..., :3].astype(np.float32).transpose(2, 0, 1)[None]

plan = {}
# faces: per cell and anchor one row of 15 (score, 4 box sides, 5 landmarks), strides 8, 16, 32
heads = [('437', '438', '439'), ('462', '463', '464'), ('487', '488', '489')]
W, T, steps, val = convert('scrfd', (3, 640, 640), {n: 1 for h in heads for n in h})
row = 0
for h in heads:
    ids = [val[n] for n in h]; _, hh, ww = T[ids[0]]
    steps.append({'op': 'rows', 'xs': ids, 'cols': [1, 4, 10], 'per': 2, 'row': row, 'sig': 1}); row += hh * ww * 2
plan['scrfd'] = {'pack': int(W.pack is not None), 'picture': {'mean': [127.5] * 3, 'std': [128] * 3}, 'rows': row, 'cols': 15, 't': T, 'w': W.table, 'steps': steps}
plan['scrfd']['check'] = sample(reference('scrfd', (chw(rgba(640, 640)) - 127.5) / 128)[None], 631)

# people: per cell x, y, w, h, objectness, "person" (the other 79 classes are not computed)
g = onnx.load(f'{app}/models/yolox_nano.onnx').graph
prod = {o: n for n in g.node for o in n.output}
last = prod[prod['output'].input[0]]
heads = []
for r in last.input:
    reg, obj, cls = prod[prod[r].input[0]].input; heads.append((reg, prod[obj].input[0], prod[cls].input[0]))
W, T, steps, val = convert('yolox_nano', (12, 208, 208), {n: 1 for h in heads for n in h}, {h[2]: 4 for h in heads})
row = 0
for h in heads:
    ids = [val[n] for n in h]; _, hh, ww = T[ids[0]]
    steps.append({'op': 'rows', 'xs': ids, 'cols': [4, 1, 1], 'per': 1, 'row': row, 'sig': 6}); row += hh * ww
plan['yolox_nano'] = {'pack': int(W.pack is not None), 'picture': {'mean': [0] * 3, 'std': [1] * 3, 'fold': 1}, 'rows': row, 'cols': 6, 't': T, 'w': W.table, 'steps': steps}
plan['yolox_nano']['check'] = sample(reference('yolox_nano', chw(rgba(416, 416))[:, ::-1])[:, :, :6], 53)

for name, (h, w), mean, std in (('r50', (112, 112), [127.5] * 3, [127.5] * 3),
                                ('osnet_ain', (256, 128), [v * 255 for v in (0.485, 0.456, 0.406)], [v * 255 for v in (0.229, 0.224, 0.225)])):
    W, T, steps, val = convert(name, (3, h, w))
    y = steps[-1]['y']; assert T[y] == [512, 1, 1], T[y]
    steps.append({'op': 'rows', 'xs': [y], 'cols': [512], 'per': 1, 'row': 0, 'sig': 0})
    plan[name] = {'pack': int(W.pack is not None), 'picture': {'mean': mean, 'std': std}, 'rows': 1, 'cols': 512, 't': T, 'w': W.table, 'steps': steps}
    x = np.concatenate([(chw(rgba(h, w, p)) - np.array(mean, np.float32)[None, :, None, None]) / np.array(std, np.float32)[None, :, None, None] for p in (0, 1)])
    plan[name]['check'] = sample(reference(name, x, name + '.weights'), 3)

out = f'{app}/models/gpu.json'
json.dump(plan, open(out, 'w'), separators=(',', ':'))
for k, v in plan.items():
    ops = {}
    for s in v['steps']: ops[s['op']] = ops.get(s['op'], 0) + 1
    print(k, len(v['steps']), 'steps', ops, '| weights', len(v['w']), '| rows', v['rows'], 'x', v['cols'])
print(out, os.path.getsize(out), 'bytes')
