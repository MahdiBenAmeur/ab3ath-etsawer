/* ab3ath's own graphics engine. It runs the four networks of the app on the phone's graphics chip with plain WebGPU.
 *
 * Why not onnxruntime for this: its graphics build is an 18 to 29 MB download, needs a browser feature that iPhones only
 * have since iOS 27 (on iOS 26 it made Safari use gigabytes and close the page), and is several times slower on these
 * networks. This file does only what they need, and nothing in it waits inside WebAssembly.
 *
 * engine/gpu.json lists the steps (made by lab/make_gpu.py on the device-lab branch); the weights are read out of the same
 * model files the processor uses.
 *
 * Numbers are kept four channels at a time: a picture of C x H x W is C/4 slices of H x W groups of four. They are half
 * precision (f16) where the chip has it, which is every iPhone.
 *
 * Two rules that keep iPhones happy:
 *   - Safari kills its graphics process when a piece of work is not done 3 s after it was handed over, waiting time
 *     included, so work goes over in small portions and never more than about a second of it at a time (see worker.js).
 *   - nothing is created while photos are scanned: every buffer and binding is made once, at the start.
 */
'use strict';
(() => {
  const GROUP = 64; // shader runs per workgroup
  const ACT = { relu: 1, sigmoid: 2, silu: 3, prelu: 4 };

  // ---------- shaders ----------
  const HEAD = (half) => `${half ? 'enable f16;\nalias F = f16;' : 'alias F = f32;'}
alias V = vec4<F>;
struct P { cs: u32, hi: u32, wi: u32, os: u32, ho: u32, wo: u32, nz: u32, pad: u32, act: u32, add: u32, k: u32, s: u32, e: vec4<u32>, f: vec4<f32>, g: vec4<f32> }
@group(0) @binding(0) var<uniform> p: P;
`;
  const bind = (list) => list.map(([name, type, write], i) => `@group(0) @binding(${i + 1}) var<storage, ${write ? 'read_write' : 'read'}> ${name}: ${type};\n`).join('');
  const XY = [['x', 'array<V>'], ['y', 'array<V>', 1]];

  /** What follows most steps: bias, adding another picture (before or after), activation. */
  const FINISH = `
fn finish(i: u32, so: u32, r: V) {
  var v = r + b[so * 2u];
  if (p.add == 1u) { v += a[i]; }
  switch p.act {
    case 1u: { v = max(v, V()); }
    case 2u: { v = 1.0 / (1.0 + exp(-max(v, V(-10.0)))); }
    case 3u: { v = v / (1.0 + exp(-max(v, V(-10.0)))); }
    case 4u: { v = select(v, v * b[so * 2u + 1u], v < V()); }
    default: {}
  }
  if (p.add == 2u) { v += a[i]; }
  y[i] = v;
}
`;
  const range = (n) => Array.from({ length: n }, (_, i) => i);

  /** Convolution, a block of bx x by pixels of one output slice at a time, so neighbours share what was read.
   *  pre: the input is scaled and shifted first (a batch norm that sits in front). dw: every channel on its own. */
  function convCode({ k, s, bx, by, pre, dw }) {
    const outs = range(by).flatMap((oy) => range(bx).map((ox) => [oy, ox])), taps = range(k).flatMap((ty) => range(k).map((tx) => [ty, tx]));
    const px = new Map(); // input pixels this block needs
    for (const [oy, ox] of outs) for (const [ty, tx] of taps) px.set(`${oy * s + ty}_${ox * s + tx}`, [oy * s + ty, ox * s + tx]);
    const rows = [...new Set([...px.values()].map((v) => v[0]))], cols = [...new Set([...px.values()].map((v) => v[1]))];
    const mask = k > 1;
    const load = (i0) => [...px].map(([id, [ry, rx]]) => {
      const v = `x[${i0} + R${ry} + X${rx}]`;
      const n = pre ? `${v} * m0 + m1` : v;
      return `    let a${id} = ${mask ? `select(V(), ${n}, r${ry} && c${rx})` : n};\n`;
    }).join('');
    const mul = (t, [ty, tx], per) => outs.map(([oy, ox]) => {
      const v = `a${oy * s + ty}_${ox * s + tx}`;
      return `    q${oy}_${ox} += ${per ? `w${t} * ${v}` : `w${t}_0 * ${v}.x + w${t}_1 * ${v}.y + w${t}_2 * ${v}.z + w${t}_3 * ${v}.w`};\n`;
    }).join('');
    return bind([...XY, ['w', 'array<V>'], ['b', 'array<V>'], ['a', 'array<V>']]) + FINISH + `
@compute @workgroup_size(${GROUP})
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  let nx = (p.wo + ${bx - 1}u) / ${bx}u;
  let ny = (p.ho + ${by - 1}u) / ${by}u;
  let row = id.x / nx;
  let z = row / ny;
  if (z >= p.nz) { return; }
  let x0 = (id.x % nx) * ${bx}u;
  let y0 = (row % ny) * ${by}u;
  let so = z % p.os;
${cols.map((c) => `  let X${c} = x0 * ${s}u + ${c}u - p.pad;${mask ? ` let c${c} = X${c} < p.wi;` : ''}\n`).join('')}${rows.map((r) => `  let Y${r} = y0 * ${s}u + ${r}u - p.pad; let R${r} = Y${r} * p.wi;${mask ? ` let r${r} = Y${r} < p.hi;` : ''}\n`).join('')}  let area = p.hi * p.wi;
${outs.map(([oy, ox]) => `  var q${oy}_${ox} = V();\n`).join('')}` + (dw ? `  {
    let i0 = z * area;
${load('i0')}${taps.map((tp, t) => `    let w${t} = w[so * ${k * k}u + ${t}u];\n${mul(t, tp, true)}`).join('')}  }
` : `  var i0 = (z / p.os) * p.cs * area;
  var wi = so * p.cs * ${k * k * 4}u;
  for (var i = 0u; i < p.cs; i++) {
${pre ? '    let m0 = b[p.os * 2u + i * 2u];\n    let m1 = b[p.os * 2u + i * 2u + 1u];\n' : ''}${load('i0')}${taps.map((tp, t) => range(4).map((j) => `    let w${t}_${j} = w[wi + ${t * 4 + j}u];\n`).join('') + mul(t, tp)).join('')}    i0 += area;
    wi += ${k * k * 4}u;
  }
`) + `  let o = (z * p.ho + y0) * p.wo + x0;
${outs.map(([oy, ox]) => `  ${ox ? `if (x0 + ${ox}u < p.wo${oy ? ` && y0 + ${oy}u < p.ho` : ''}) ` : oy ? `if (y0 + ${oy}u < p.ho) ` : ''}{ finish(o + ${oy}u * p.wo + ${ox}u, so, q${oy}_${ox}); }\n`).join('')}}
`;
  }

  /** Any other kernel size, one pixel at a time. */
  const convAnyCode = ({ pre }) => bind([...XY, ['w', 'array<V>'], ['b', 'array<V>'], ['a', 'array<V>']]) + FINISH + `
@compute @workgroup_size(${GROUP})
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  let row = id.x / p.wo;
  let z = row / p.ho;
  if (z >= p.nz) { return; }
  let x0 = (id.x % p.wo) * p.s - p.pad;
  let y0 = (row % p.ho) * p.s - p.pad;
  let so = z % p.os;
  let area = p.hi * p.wi;
  let i0 = (z / p.os) * p.cs * area;
  let w0 = so * p.cs * p.k * p.k * 4u;
  var q = V();
  for (var i = 0u; i < p.cs; i++) {
${pre ? '    let m0 = b[p.os * 2u + i * 2u];\n    let m1 = b[p.os * 2u + i * 2u + 1u];\n' : ''}    for (var ty = 0u; ty < p.k; ty++) {
      if (y0 + ty >= p.hi) { continue; }
      for (var tx = 0u; tx < p.k; tx++) {
        if (x0 + tx >= p.wi) { continue; }
        let v = x[i0 + i * area + (y0 + ty) * p.wi + x0 + tx]${pre ? ' * m0 + m1' : ''};
        let j = w0 + ((i * p.k + ty) * p.k + tx) * 4u;
        q += w[j] * v.x + w[j + 1u] * v.y + w[j + 2u] * v.z + w[j + 3u] * v.w;
      }
    }
  }
  finish(id.x, so, q);
}
`;

  /** 1 x 1 convolution, where most of the work is: P pixels of Q output slices at a time, so that every number read from
   *  memory is used P or Q times. Also the middle part of the fast 3 x 3 (wino): there every frequency is a picture with
   *  weights of its own. The picture counts as one long row. */
  function mixCode({ P, Q, pre, wino, lay }) {
    const ps = range(P), qs = range(Q), F = wino ? '(n % p.k)' : '0u';
    const [w0, wq, step] = lay === 2 ? [`(${F} * osr * p.cs + so) * 4u`, '4u', 'osr * 4u'] : lay === 1 ? [`(${F} * osr + so) * ws`, '4u', `${4 * Q}u`] : [`(${F} * osr + so) * ws`, 'ws', '4u'];
    const finish = (q, j) => {
      const when = [q && `so + ${q}u < p.os`, j && `x0 + ${j}u < p.wo`].filter(Boolean).join(' && '), i = `o + p.wo * ${q}u + ${j}u`;
      return `  ${when ? `if (${when}) ` : ''}{ ${wino ? `y[${i}] = r${q}_${j};` : `finish(${i}, so + ${q}u, r${q}_${j});`} }\n`;
    };
    return bind([...XY, ['w', 'array<V>'], ...(wino ? [] : [['b', 'array<V>'], ['a', 'array<V>']])]) + (wino ? '' : FINISH) + `
@compute @workgroup_size(${GROUP})
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  let nx = (p.wo + ${P - 1}u) / ${P}u;
  let nq = (p.os + ${Q - 1}u) / ${Q}u;
  let row = id.x / nx;
  let n = row / nq;
  if (n >= p.nz) { return; }
  let x0 = (id.x % nx) * ${P}u;
  let so = (row % nq) * ${Q}u;
  let ws = p.cs * 4u;
  let osr = nq * ${Q}u;
  var i0 = n * p.cs * p.wi + x0;
  var w0 = ${w0};
${qs.map((q) => ps.map((j) => `  var r${q}_${j} = V();\n`).join('')).join('')}  for (var i = 0u; i < p.cs; i++) {
${pre ? '    let m0 = b[p.os * 2u + i * 2u];\n    let m1 = b[p.os * 2u + i * 2u + 1u];\n' : ''}${ps.map((j) => `    let a${j} = x[i0 + ${j}u]${pre ? ' * m0 + m1' : ''};\n`).join('')}${qs.map((q) => range(4).map((c) => `    let w${q}_${c} = w[w0 + ${wq} * ${q}u + ${c}u];\n`).join('')).join('')}${qs.map((q) => ps.map((j) => `    r${q}_${j} += w${q}_0 * a${j}.x + w${q}_1 * a${j}.y + w${q}_2 * a${j}.z + w${q}_3 * a${j}.w;\n`).join('')).join('')}    i0 += p.wi;
    w0 += ${step};
  }
  let o = (n * p.os + so) * p.wo + x0;
${qs.map((q) => ps.map((j) => finish(q, j)).join('')).join('')}}
`;
  }

  /* The fast 3 x 3 convolution (Winograd). Tiles of M x M pixels are turned into (M + 2)^2 "frequencies", where a 3 x 3
   * convolution is a 1 x 1 one, and turned back. M = 4 needs a quarter of the multiplications and four times the memory
   * for weights, M = 2 a bit less than half and 1.8 times. M = 4 with the points of Google's TFLite (0, 1/sqrt 2,
   * sqrt 2), which lose half as much in half precision as the usual ones. */
  const WINO = {
    2: {
      g: [[-1, 0, 0], [0.5, 0.5, 0.5], [0.5, -0.5, 0.5], [0, 0, 1]],
      into: (d, o) => `let ${o(0)} = ${d(2)} - ${d(0)}; let ${o(1)} = ${d(1)} + ${d(2)}; let ${o(2)} = ${d(2)} - ${d(1)}; let ${o(3)} = ${d(3)} - ${d(1)};`,
      out: (v, o) => `let ${o(0)} = ${v(0)} + ${v(1)} + ${v(2)}; let ${o(1)} = ${v(1)} - ${v(2)} + ${v(3)};`,
    },
    4: {
      g: [[1, 0, 0], [-2 / 3, -Math.SQRT2 / 3, -1 / 3], [-2 / 3, Math.SQRT2 / 3, -1 / 3], [1 / 6, Math.SQRT2 / 6, 1 / 3], [1 / 6, -Math.SQRT2 / 6, 1 / 3], [0, 0, 1]],
      into: (d, o, t) => `let e${t} = ${d(4)} - 2.0 * ${d(2)}; let f${t} = 0.70710678 * ${d(3)} - 1.41421356 * ${d(1)}; let g${t} = ${d(4)} - 0.5 * ${d(2)}; let h${t} = 1.41421356 * ${d(3)} - 0.70710678 * ${d(1)}; let ${o(0)} = ${d(0)} - 2.5 * ${d(2)} + ${d(4)}; let ${o(1)} = e${t} + f${t}; let ${o(2)} = e${t} - f${t}; let ${o(3)} = g${t} + h${t}; let ${o(4)} = g${t} - h${t}; let ${o(5)} = ${d(1)} - 2.5 * ${d(3)} + ${d(5)};`,
      out: (v, o, t) => `let e${t} = ${v(1)} + ${v(2)}; let f${t} = ${v(1)} - ${v(2)}; let g${t} = ${v(3)} + ${v(4)}; let h${t} = ${v(3)} - ${v(4)}; let ${o(0)} = ${v(0)} + e${t} + g${t}; let ${o(1)} = 0.70710678 * f${t} + 1.41421356 * h${t}; let ${o(2)} = 0.5 * e${t} + 2.0 * g${t}; let ${o(3)} = 0.35355339 * f${t} + 2.82842712 * h${t} + ${v(5)};`,
    },
  };
  function winoIn({ M, pre }) {
    const N = M + 2, r = range(N), T = WINO[M].into;
    return bind([...XY, ['b', 'array<V>']]) + `
@compute @workgroup_size(${GROUP})
fn main(@builtin(global_invocation_id) id: vec3<u32>) { // ho x wo: tiles
  let row = id.x / p.wo;
  let z = row / p.ho;
  if (z >= p.nz) { return; }
  let i = z % p.cs;
${pre ? '  let m0 = b[p.os * 2u + i * 2u];\n  let m1 = b[p.os * 2u + i * 2u + 1u];\n' : ''}  let i0 = z * p.hi * p.wi;
${r.map((c) => `  let X${c} = (id.x % p.wo) * ${M}u + ${c}u - 1u; let c${c} = X${c} < p.wi;\n`).join('')}${r.map((c) => `  let Y${c} = (row % p.ho) * ${M}u + ${c}u - 1u; let r${c} = Y${c} < p.hi; let R${c} = i0 + Y${c} * p.wi;\n`).join('')}${r.map((a) => r.map((c) => `  let d${a}_${c} = select(V(), x[R${a} + X${c}]${pre ? ' * m0 + m1' : ''}, r${a} && c${c});\n`).join('')).join('')}${r.map((a) => `  ${T((c) => `d${a}_${c}`, (c) => `t${a}_${c}`, `r${a}`)}\n`).join('')}${r.map((c) => `  ${T((a) => `t${a}_${c}`, (a) => `u${a}_${c}`, `c${c}`)}\n`).join('')}  let area = p.ho * p.wo;
  let o = ((z / p.cs) * ${N * N}u * p.cs + i) * area + id.x % area;
  let f = p.cs * area;
${r.map((a) => r.map((c) => `  y[o + f * ${a * N + c}u] = u${a}_${c};\n`).join('')).join('')}}
`;
  }
  function winoOut({ M }) {
    const N = M + 2, r = range(N), m = range(M), T = WINO[M].out;
    const finish = (a, c) => {
      const when = [a && `y0 + ${a}u < p.ho`, c && `x0 + ${c}u < p.wo`].filter(Boolean).join(' && ');
      return `  ${when ? `if (${when}) ` : ''}{ finish(o + ${a}u * p.wo + ${c}u, so, q${a}_${c}); }\n`;
    };
    return bind([...XY, ['b', 'array<V>'], ['a', 'array<V>']]) + FINISH + `
@compute @workgroup_size(${GROUP})
fn main(@builtin(global_invocation_id) id: vec3<u32>) { // hi x wi: tiles
  let row = id.x / p.wi;
  let z = row / p.hi;
  if (z >= p.nz) { return; }
  let so = z % p.os;
  let area = p.hi * p.wi;
  let i = ((z / p.os) * ${N * N}u * p.os + so) * area + id.x % area;
  let f = p.os * area;
${r.map((a) => r.map((c) => `  let v${a}_${c} = x[i + f * ${a * N + c}u];\n`).join('')).join('')}${r.map((a) => `  ${T((c) => `v${a}_${c}`, (c) => `t${a}_${c}`, `r${a}`)}\n`).join('')}${m.map((c) => `  ${T((a) => `t${a}_${c}`, (a) => `q${a}_${c}`, `c${c}`)}\n`).join('')}  let x0 = (id.x % p.wi) * ${M}u;
  let y0 = (row % p.hi) * ${M}u;
  let o = (z * p.ho + y0) * p.wo + x0;
${m.map((a) => m.map((c) => finish(a, c)).join('')).join('')}}
`;
  }

  /** Every input of every slice to one pixel (the last step of the face model). Few outputs, so 64 runs share each. */
  const wholeCode = ({ pre }) => bind([...XY, ['w', 'array<V>'], ['b', 'array<V>'], ['a', 'array<V>']]) + FINISH + `
var<workgroup> part: array<vec4<f32>, ${GROUP}>;
@compute @workgroup_size(${GROUP})
fn main(@builtin(local_invocation_index) l: u32, @builtin(workgroup_id) g: vec3<u32>) {
  let area = p.hi * p.wi;
  let all = p.cs * area;
  let so = g.x % p.os;
  let i0 = (g.x / p.os) * all;
  let w0 = so * all * 4u;
  var q = vec4<f32>();
  for (var i = l; i < all; i += ${GROUP}u) {
${pre ? '    let s = p.os * 2u + (i / area) * 2u;\n' : ''}    let v = x[i0 + i]${pre ? ' * b[s] + b[s + 1u]' : ''};
    let j = w0 + i * 4u;
    q += vec4<f32>(w[j] * v.x + w[j + 1u] * v.y + w[j + 2u] * v.z + w[j + 3u] * v.w);
  }
  part[l] = q;
  workgroupBarrier();
  if (l == 0u) {
    var t = vec4<f32>();
    for (var i = 0u; i < ${GROUP}u; i++) { t += part[i]; }
    finish(g.x, so, V(t));
  }
}
`;

  const GATE = bind([...XY, ['gate', 'array<V>'], ['b', 'array<V>'], ['a', 'array<V>']]) + FINISH + `
@compute @workgroup_size(${GROUP})
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  let z = id.x / (p.ho * p.wo);
  if (z >= p.nz) { return; }
  finish(id.x, z % p.os, x[id.x] * gate[z]);
}
`;
  const UP = bind([...XY, ['b', 'array<V>'], ['a', 'array<V>']]) + FINISH + `
@compute @workgroup_size(${GROUP})
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  let row = id.x / p.wo;
  let z = row / p.ho;
  if (z >= p.nz) { return; }
  finish(id.x, z % p.os, x[(z * p.hi + (row % p.ho) / 2u) * p.wi + (id.x % p.wo) / 2u]);
}
`;
  const POOL = bind(XY) + `
@compute @workgroup_size(${GROUP})
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  let row = id.x / p.wo;
  let z = row / p.ho;
  if (z >= p.nz) { return; }
  let x0 = (id.x % p.wo) * p.s - p.pad;
  let y0 = (row % p.ho) * p.s - p.pad;
  let i0 = z * p.hi;
  var top = V(-60000.0);
  var sum = V();
  for (var ty = 0u; ty < p.k; ty++) {
    if (y0 + ty >= p.hi) { continue; }
    for (var tx = 0u; tx < p.k; tx++) {
      if (x0 + tx >= p.wi) { continue; }
      let v = x[(i0 + y0 + ty) * p.wi + x0 + tx];
      top = max(top, v);
      sum += v;
    }
  }
  y[id.x] = select(sum / F(p.k * p.k), top, p.e.x == 1u);
}
`;
  const CAT = bind([['x0', 'array<V>'], ['y', 'array<V>', 1], ['x1', 'array<V>'], ['x2', 'array<V>'], ['x3', 'array<V>']]) + `
@compute @workgroup_size(${GROUP})
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  let area = p.ho * p.wo;
  let z = id.x / area;
  if (z >= p.nz) { return; }
  let i = id.x % area;
  let n = z / p.os;
  let so = z % p.os;
  if (so < p.e.x) { y[id.x] = x0[(n * p.e.x + so) * area + i]; return; }
  if (so < p.e.y) { let c = p.e.y - p.e.x; y[id.x] = x1[(n * c + so - p.e.x) * area + i]; return; }
  if (so < p.e.z) { let c = p.e.z - p.e.y; y[id.x] = x2[(n * c + so - p.e.y) * area + i]; return; }
  let c = p.e.w - p.e.z;
  y[id.x] = x3[(n * c + so - p.e.z) * area + i];
}
`;
  /** The average of a whole slice: 64 runs each add up a share (in full precision, thousands of numbers), one adds those. */
  const GAP = bind(XY) + `
var<workgroup> part: array<vec4<f32>, ${GROUP}>;
@compute @workgroup_size(${GROUP})
fn main(@builtin(local_invocation_index) l: u32, @builtin(workgroup_id) g: vec3<u32>) {
  let area = p.hi * p.wi;
  let i0 = g.x * area;
  var s = vec4<f32>();
  for (var i = l; i < area; i += ${GROUP}u) { s += vec4<f32>(x[i0 + i]); }
  part[l] = s;
  workgroupBarrier();
  if (l == 0u) {
    var t = vec4<f32>();
    for (var i = 0u; i < ${GROUP}u; i++) { t += part[i]; }
    y[g.x] = V(t / f32(area));
  }
}
`;
  /** Instance norm: every channel of every picture gets its own average and spread. */
  const INORM = bind([...XY, ['w', 'array<V>'], ['b', 'array<V>'], ['a', 'array<V>']]) + FINISH + `
var<workgroup> one: array<vec4<f32>, ${GROUP}>;
var<workgroup> two: array<vec4<f32>, ${GROUP}>;
@compute @workgroup_size(${GROUP})
fn main(@builtin(local_invocation_index) l: u32, @builtin(workgroup_id) g: vec3<u32>) {
  let area = p.hi * p.wi;
  let i0 = g.x * area;
  let so = g.x % p.os;
  var s = vec4<f32>();
  var q = vec4<f32>();
  for (var i = l; i < area; i += ${GROUP}u) { let v = vec4<f32>(x[i0 + i]); s += v; q += v * v; }
  one[l] = s;
  two[l] = q;
  workgroupBarrier();
  s = vec4<f32>();
  q = vec4<f32>();
  for (var i = 0u; i < ${GROUP}u; i++) { s += one[i]; q += two[i]; }
  let mean = s / f32(area);
  let mul = vec4<f32>(w[so * 2u]) / sqrt(max(q / f32(area) - mean * mean, vec4<f32>()) + p.f.x);
  let add = vec4<f32>(w[so * 2u + 1u]) - mean * mul;
  for (var i = l; i < area; i += ${GROUP}u) { finish(i0 + i, so, V(vec4<f32>(x[i0 + i]) * mul + add)); }
}
`;
  /** RGBA bytes to numbers. */
  const PICTURE = bind([['x', 'array<u32>'], ['y', 'array<V>', 1]]) + `
@compute @workgroup_size(${GROUP})
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  if (id.x >= p.nz) { return; }
  y[id.x] = V((unpack4x8unorm(x[id.x]) * 255.0 - p.f) * p.g);
}
`;
  /** The people finder looks at blue, green, red, with every 2 x 2 pixels folded into 12 channels. */
  const FOLD = bind([['x', 'array<u32>'], ['y', 'array<V>', 1]]) + `
@compute @workgroup_size(${GROUP})
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  let area = p.ho * p.wo;
  if (id.x >= area) { return; }
  let i = (id.x / p.wo) * 2u * p.wi + (id.x % p.wo) * 2u;
  let tl = (unpack4x8unorm(x[i]) * 255.0 - p.f) * p.g;
  let tr = (unpack4x8unorm(x[i + 1u]) * 255.0 - p.f) * p.g;
  let bl = (unpack4x8unorm(x[i + p.wi]) * 255.0 - p.f) * p.g;
  let br = (unpack4x8unorm(x[i + p.wi + 1u]) * 255.0 - p.f) * p.g;
  y[id.x] = V(vec4<f32>(tl.z, tl.y, tl.x, bl.z));
  y[id.x + area] = V(vec4<f32>(bl.y, bl.x, tr.z, tr.y));
  y[id.x + area * 2u] = V(vec4<f32>(tr.x, br.z, br.y, br.x));
}
`;
  /** Answers. Up to three pictures side by side become rows of numbers. With a limit (f.x), only the rows that score
   *  above it are kept, as [row number, columns...], so there is little to read back. */
  const ROWS = bind([['x0', 'array<V>'], ['o', 'Out', 1], ['x1', 'array<V>'], ['x2', 'array<V>']]).replace(/^/, 'struct Out { n: atomic<u32>, r: array<f32> }\n') + `
fn sig(v: f32, on: bool) -> f32 { return select(v, 1.0 / (1.0 + exp(-v)), on); }
@compute @workgroup_size(${GROUP})
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  let area = p.hi * p.wi;
  let per = p.k;
  let cell = id.x / per;
  if (cell >= area * p.nz) { return; }
  let n = cell / area;       // which picture of the batch
  let at = cell % area;
  let j = id.x % per;        // which anchor
  let c0 = p.e.x; let c1 = p.e.y; let c2 = p.e.z;
  let cols = c0 + c1 + c2;
  let row = p.s + id.x;
  let s0 = (per * c0 + 3u) / 4u; let s1 = (per * c1 + 3u) / 4u; let s2 = (per * c2 + 3u) / 4u;
  var to = row * cols;
  if (p.act == 1u) {
    var score = sig(f32(x0[(n * s0 + j / 4u) * area + at][j % 4u]), true);
    if (p.add == 1u) { score = sig(f32(x1[(n * s1) * area + at][0]), true) * sig(f32(x2[(n * s2) * area + at][0]), true); }
    if (score < p.f.x) { return; }
    let slot = atomicAdd(&o.n, 1u);
    if (slot >= p.os) { return; }
    to = slot * (cols + 1u);
    o.r[to] = f32(row);
    to += 1u;
  }
  for (var c = 0u; c < c0; c++) { let k = j * c0 + c; o.r[to + c] = sig(f32(x0[(n * s0 + k / 4u) * area + at][k % 4u]), (p.e.w & 1u) != 0u); }
  for (var c = 0u; c < c1; c++) { let k = j * c1 + c; o.r[to + c0 + c] = sig(f32(x1[(n * s1 + k / 4u) * area + at][k % 4u]), (p.e.w & 2u) != 0u); }
  for (var c = 0u; c < c2; c++) { let k = j * c2 + c; o.r[to + c0 + c1 + c] = sig(f32(x2[(n * s2 + k / 4u) * area + at][k % 4u]), (p.e.w & 4u) != 0u); }
}
`;

  /** Weights from the model files (bytes with a scale per output channel, or plain numbers) into groups of four. */
  const WEIGHTS = bind([['raw', 'array<u32>'], ['y', 'array<V>', 1]]) + `
fn number(o: u32, i: u32, t: u32) -> F {
  if (o >= p.e.x || i >= p.e.y) { return F(0); }
  let n = (o * p.e.y + i) * p.k + t;
  if (p.act == 0u) { return F(bitcast<f32>(raw[p.e.z + n])); }
  let q = extractBits(bitcast<i32>(raw[p.e.z + n / 4u]), (n % 4u) * 8u, 8u);
  return F(f32(q) * bitcast<f32>(raw[p.e.w + o]));
}
/** Where the weights of input slice i for output slice o go. */
fn place(o: u32, i: u32) -> u32 {
  switch p.pad {
    case 1u: { return ((o / p.s) * p.cs + i) * p.s + o % p.s; }
    case 2u: { return i * p.os + o; }
    default: { return o * p.cs + i; }
  }
}
@compute @workgroup_size(${GROUP})
fn main(@builtin(global_invocation_id) id: vec3<u32>, @builtin(num_workgroups) nw: vec3<u32>) {
  let j = id.y * nw.x * ${GROUP}u + id.x;
  if (j >= p.nz) { return; }
  if (p.add == 1u) { // every channel on its own
    let o = (j / p.k) * 4u; let t = j % p.k;
    y[j] = V(number(o, 0u, t), number(o + 1u, 0u, t), number(o + 2u, 0u, t), number(o + 3u, 0u, t));
    return;
  }
  let t = j % p.k; let r = j / p.k;
  let i = (r % p.cs) * 4u; let o = (r / p.cs) * 4u;
  let to = (place(r / p.cs, r % p.cs) * p.k + t) * 4u;
  for (var c = 0u; c < 4u; c++) { y[to + c] = V(number(o, i + c, t), number(o + 1u, i + c, t), number(o + 2u, i + c, t), number(o + 3u, i + c, t)); }
}
`;

  /** The same for the fast 3 x 3: every 3 x 3 kernel becomes N x N numbers. In full precision, rounded once at the end. */
  const winoWeights = (M) => {
    const N = M + 2, r = range(N), g = WINO[M].g;
    const mix = (row, v) => row.map((n, j) => (n ? `${n.toFixed(9)} * ${v(j)}` : '')).filter(Boolean).join(' + ');
    return WEIGHTS.slice(0, WEIGHTS.indexOf('@compute')).replaceAll('F(', 'f32(').replace('-> F ', '-> f32 ') + `
@compute @workgroup_size(${GROUP})
fn main(@builtin(global_invocation_id) id: vec3<u32>, @builtin(num_workgroups) nw: vec3<u32>) {
  let j = id.y * nw.x * ${GROUP}u + id.x;
  if (j >= p.nz) { return; }
  let i = (j % p.cs) * 4u;
  let o = (j / p.cs) * 4u;
  let to = place(o / 4u, i / 4u) * 4u;
  let all = p.cs * p.os * 4u;
  for (var c = 0u; c < 4u; c++) {
${range(9).map((t) => `    let k${t} = vec4<f32>(number(o, i + c, ${t}u), number(o + 1u, i + c, ${t}u), number(o + 2u, i + c, ${t}u), number(o + 3u, i + c, ${t}u));\n`).join('')}${r.map((a) => range(3).map((x) => `    let e${a}_${x} = ${mix(g[a], (y) => `k${y * 3 + x}`)};\n`).join('')).join('')}${r.map((a) => r.map((d) => `    y[${a * N + d}u * all + to + c] = V(${mix(g[d], (x) => `e${a}_${x}`)});\n`).join('')).join('')}  }
}
`;
  };

  // ---------- numbers ----------
  const one = new Float32Array(1), bits = new Uint32Array(one.buffer);
  function toHalf(v) {
    one[0] = v;
    const x = bits[0], s = (x >>> 16) & 0x8000, e = ((x >>> 23) & 255) - 112, m = x & 0x7fffff;
    if (e >= 31) return s | 0x7bff;
    if (e <= 0) return e < -10 ? s : s | ((((m | 0x800000) >> (1 - e)) + 0x1000) >> 13);
    return s | (((e << 10) | (m >> 13)) + ((m >> 12) & 1));
  }
  const up4 = (n) => Math.ceil(n / 4);

  /** One network, ready to run on up to `batch` pictures at once. */
  class Net {
    constructor(gpu, name, plan, files, batch) {
      Object.assign(this, { gpu, name, plan, batch, files: { ...files }, steps: [], T: plan.t.map(([c, h, w]) => ({ c, s: up4(c), h, w })) });
      const P = plan.picture;
      this.inW = P.fold ? this.T[0].w * 2 : this.T[0].w; this.inH = P.fold ? this.T[0].h * 2 : this.T[0].h;
      this.inBytes = this.inW * this.inH * 4;
      this.keep = plan.rows > 1 ? 1500 : 0; // rows worth reading back
    }

    /** The bytes of a weight, wherever it is. */
    bytes(i) {
      const [t, at, n, c] = this.plan.w[i], f = t === 'g' ? this.files.onnx : this.files.pack || this.files.onnx;
      return { t, n, c, at, src: new Uint8Array(f, at, t === 'i' ? 4 * c + n : 4 * n) };
    }
    numbers(i) {
      const b = this.bytes(i);
      if (b.t !== 'i') return new Float32Array(b.src.slice().buffer);
      const s = new Float32Array(b.src.slice(0, 4 * b.c).buffer), q = new Int8Array(b.src.buffer, b.src.byteOffset + 4 * b.c, b.n), per = b.n / b.c;
      return Float32Array.from(q, (v, k) => v * s[Math.floor(k / per)]);
    }
    /** A batch norm as one multiply and one add per channel. */
    norm(refs, eps) {
      const [scale, shift, mean, spread] = refs.map((r) => this.numbers(r));
      const mul = scale.map((v, i) => v / Math.sqrt(spread[i] + eps));
      return { mul, add: shift.map((v, i) => v - mean[i] * mul[i]) };
    }

    /** Works out every step: which shader, which numbers, which pictures live where. Nothing is made on the chip yet. */
    plot() {
      const { plan, T, gpu, batch } = this, last = [];
      const uses = (s) => [s.x, s.add, s.g, ...(s.xs || [])].filter((v) => v != null);
      plan.steps.forEach((s, i) => { for (const t of uses(s)) last[t] = i; });
      const busy = new Set(); // slots of the shared memory in use at this point
      const grab = (need) => {
        const free = gpu.slots.filter((s) => !busy.has(s)).sort((a, b) => a.size - b.size);
        let s = free.find((f) => f.size >= need) || free.pop();
        if (!s) { s = { size: 0 }; gpu.slots.push(s); }
        s.size = Math.max(s.size, need);
        busy.add(s);
        return s;
      };
      const take = (t) => { T[t].slot = grab(T[t].s * T[t].h * T[t].w * gpu.vec * batch); };
      const [MP, MQ, ML] = gpu.opts.mix || [4, 4, 1], [WP, WQ, WL] = gpu.opts.wmix || gpu.opts.mix || [4, 4, 1];
      const add = (kind, code, dims, buffers, per, groups) => this.steps.push({ kind, pipe: gpu.pipe(kind, code), dims, buffers, per, groups });
      take(0);
      const P = plan.picture, t0 = T[0];
      add(P.fold ? 'fold' : 'picture', P.fold ? FOLD : PICTURE, { hi: this.inH, wi: this.inW, ho: t0.h, wo: t0.w, nz: t0.h * t0.w * batch, f: [...P.mean, 0], g: [...P.std.map((v) => 1 / v), 0] }, ['input', t0], t0.h * t0.w);
      plan.steps.forEach((s, i) => {
        const X = T[s.x], Y = T[s.y];
        if (s.y != null) take(s.y);
        const act = ACT[s.act] || 0, A = s.add == null ? null : T[s.add], join = A ? (s.first ? 1 : 2) : 0;
        const dims = Y && { cs: X && X.s, hi: X && X.h, wi: X && X.w, os: Y.s, ho: Y.h, wo: Y.w, nz: Y.s * batch, act, add: join, k: s.k, s: s.s, pad: s.p || 0 };
        const area = Y && Y.h * Y.w;
        if (s.op === 'conv') {
          const pre = s.pre ? 1 : 0, M = this.fast(s, X, Y), mix = s.k === 1 && s.s === 1 && !s.dw;
          const w = this.weight(s, X, Y, M, M ? WQ : mix ? MQ : 1, M ? WL : mix ? ML : 0), b = this.extras(s, X, Y);
          if (M) {
            const F = (M + 2) ** 2, h = Math.ceil(Y.h / M), wd = Math.ceil(Y.w / M), tiles = h * wd, P = Math.min(WP, tiles > 4 ? 8 : 4);
            const u = { slot: grab(F * X.s * tiles * gpu.vec * batch) }, v = { slot: grab(F * Y.s * tiles * gpu.vec * batch) };
            add(`wi${M}${pre}`, winoIn({ M, pre }), { ...dims, ho: h, wo: wd, nz: X.s * batch }, [X, u, b], tiles * X.s);
            add(`wm${P}${WQ}${WL}`, mixCode({ P, Q: WQ, wino: 1, lay: WL }), { cs: X.s, wi: tiles, os: Y.s, wo: tiles, nz: F * batch, k: F }, [u, v, w], Math.ceil(tiles / P) * Math.ceil(Y.s / WQ) * F);
            add(`wo${M}`, winoOut({ M }), { ...dims, hi: h, wi: wd }, [v, Y, b, A], tiles * Y.s);
            busy.delete(u.slot); busy.delete(v.slot);
          } else if (s.dw) add(`dw${s.k}${s.s}`, convCode({ k: s.k, s: s.s, bx: 2, by: 2, dw: 1 }), dims, [X, Y, w, b, A], Math.ceil(Y.w / 2) * Math.ceil(Y.h / 2) * Y.s);
          else if (mix) add(`mix${MP}${MQ}${ML}${pre}`, mixCode({ P: MP, Q: MQ, pre, lay: ML }), { ...dims, wi: area, wo: area, nz: batch }, [X, Y, w, b, A], Math.ceil(area / MP) * Math.ceil(Y.s / MQ));
          else if (s.k === X.h && s.k === X.w && !s.p) add(`whole${pre}`, wholeCode({ pre }), dims, [X, Y, w, b, A], 0, Y.s);
          else if (s.k === 1) add(`k1s${s.s}${pre}`, convCode({ k: 1, s: s.s, bx: 4, by: 1, pre }), dims, [X, Y, w, b, A], Math.ceil(Y.w / 4) * Y.h * Y.s);
          else if (s.k === 3) add(`k3${s.s}${pre}`, convCode({ k: 3, s: s.s, bx: 2, by: 2, pre }), dims, [X, Y, w, b, A], Math.ceil(Y.w / 2) * Math.ceil(Y.h / 2) * Y.s);
          else add(`any${pre}`, convAnyCode({ pre }), dims, [X, Y, w, b, A], area * Y.s);
        } else if (s.op === 'gate') add('gate', GATE, dims, [X, Y, T[s.g], 'zeros', A], area * Y.s);
        else if (s.op === 'up') add('up', UP, dims, [X, Y, 'zeros', A], area * Y.s);
        else if (s.op === 'pool') add('pool', POOL, { ...dims, e: [s.max, 0, 0, 0] }, [X, Y], area * Y.s);
        else if (s.op === 'gap') add('gap', GAP, dims, [X, Y], 0, Y.s);
        else if (s.op === 'inorm') {
          const both = gpu.small(Y.s * 8, (out) => {
            const w = this.numbers(s.w), b = this.numbers(s.b);
            for (let c = 0; c < Y.c; c++) { out[(c >> 2) * 8 + (c & 3)] = w[c]; out[(c >> 2) * 8 + 4 + (c & 3)] = b[c]; }
          });
          add('inorm', INORM, { ...dims, f: [s.eps, 0, 0, 0] }, [X, Y, both, 'zeros', A], 0, Y.s);
        } else if (s.op === 'cat') {
          const xs = s.xs.map((t) => T[t]); let sum = 0;
          const e = range(4).map((j) => (sum += xs[j] ? xs[j].s : 0));
          add('cat', CAT, { ...dims, e }, [xs[0], Y, xs[1], xs[2], xs[3]], area * Y.s);
        } else if (s.op === 'rows') {
          const xs = s.xs.map((t) => T[t]), [c0, c1 = 0, c2 = 0] = s.cols;
          const d = { hi: xs[0].h, wi: xs[0].w, k: s.per, s: s.row, nz: batch, os: this.keep, act: this.keep ? 1 : 0, add: this.name === 'yolox_nano' ? 1 : 0, e: [c0, c1, c2, s.sig], f: [this.name === 'yolox_nano' ? 0.4 : 0.5, 0, 0, 0] };
          add('rows', ROWS, d, [xs[0], 'answers', xs[1], xs[2]], xs[0].h * xs[0].w * s.per);
        } else throw new Error('unknown step ' + s.op);
        for (const t of uses(s)) if (last[t] === i) busy.delete(T[t].slot);
      });
      this.answers = 4 + 4 * (this.keep ? Math.max(this.keep * (plan.cols + 1), plan.rows * plan.cols) : plan.cols * batch);
    }

    /** Is the fast 3 x 3 worth it here, and with which tile size? */
    fast(s, X, Y) {
      const w = this.gpu.opts.wino || { m4: 32, m2: 49 }, tiles = (m) => Math.ceil(Y.h / m) * Math.ceil(Y.w / m);
      if (s.k !== 3 || s.s !== 1 || s.dw || s.p !== 1 || X.s < 8 || Y.s < 8) return 0;
      return tiles(4) >= w.m4 ? 4 : tiles(2) >= w.m2 ? 2 : 0;
    }

    /** Hands the weights of a convolution to the chip's own unpacking (see WEIGHTS). */
    weight(s, X, Y, M, Q, lay) {
      const [t, , n, c] = this.plan.w[s.w], kk = s.k * s.k, co = Y.c, ci = s.dw ? 1 : X.c, os = Math.ceil(Y.s / Q) * Q;
      const count = s.dw ? Y.s * kk : Y.s * X.s * (M ? 1 : kk); // invocations: one per group of 4 (dw), 4 x 4, or 4 x 4 x 9 (fast)
      const out = { bytes: (s.dw ? count : os * X.s * 4 * (M ? (M + 2) ** 2 : kk)) * this.gpu.vec };
      const read = () => {
        const { src } = this.bytes(s.w);
        if (!s.bn) return src;
        const after = this.norm(s.bn, s.bneps); // a batch norm behind it: goes into the weights and the bias
        if (t === 'i') { const own = src.slice(), sc = new Float32Array(own.buffer, 0, c); after.mul.forEach((m, k) => { sc[k] *= m; }); return own; }
        const f = this.numbers(s.w), per = f.length / after.mul.length;
        return new Uint8Array(f.map((v, k) => v * after.mul[Math.floor(k / per)]).buffer);
      };
      this.gpu.unpack.push({ read, size: t === 'i' ? 4 * c + n : 4 * n, out, count, M, Q, lay, os, dw: s.dw ? 1 : 0, bytes: t === 'i' ? c : 0, co, ci, kk, cs: X.s });
      return out;
    }
    /** Bias and slope of each output slice, then what the input is scaled and shifted by. */
    extras(s, X, Y) {
      return this.gpu.small(Y.s * 8 + (s.pre ? X.s * 8 : 0), (out) => {
        const put = (list, at) => list && list.forEach((v, c) => { if (at + (c >> 2) * 8 < out.length) out[at + (c >> 2) * 8 + (c & 3)] = v; });
        let bias = s.b == null ? null : this.numbers(s.b).slice(0, Y.c);
        if (s.bn) { const after = this.norm(s.bn, s.bneps); bias = after.add.map((v, c) => v + (bias ? bias[c] : 0) * after.mul[c]); }
        put(bias, 0);
        if (s.slope != null) put(this.numbers(s.slope), 4);
        if (s.pre) { const n = this.norm(s.pre, s.eps); put(n.mul, Y.s * 8); put(n.add, Y.s * 8 + 4); }
      });
    }

    encode(pass, n, from = 0, to = this.steps.length) {
      for (let i = from; i < to; i++) {
        const s = this.steps[i];
        pass.setPipeline(s.ready);
        pass.setBindGroup(0, s.group);
        pass.dispatchWorkgroups(s.groups ? s.groups * n : Math.ceil(s.per * n / GROUP));
      }
    }
    /** How many bytes n pictures answer with. */
    size(n, all) { return 4 + 4 * (this.keep ? (all ? this.plan.rows * this.plan.cols : this.keep * (this.plan.cols + 1)) : this.plan.cols * n); }
  }

  class Gpu {
    /** plan: engine/gpu.json. files: { scrfd: { onnx }, r50: { onnx, pack }, ... } as ArrayBuffers, or promises of them: the
     *  shaders are built while the files are still coming.
     *  opts: batch: { r50: 4, ... }, half: false for full precision, profile: true to time every step. For comparing: mix and
     *  wmix (block shape and weight order of the 1 x 1, and of the fast 3 x 3), wino: { m4, m2 } (the fewest tiles for which the
     *  fast 3 x 3 is used). On Apple chips every mix does equally well and the fast 3 x 3 takes a face from 13 to 8 ms. */
    static async start(plan, files, opts = {}) {
      const adapter = opts.adapter || await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
      if (!adapter) throw new Error('no graphics chip available to the scanner');
      const g = new Gpu();
      g.opts = opts;
      g.half = opts.half !== false && adapter.features.has('shader-f16');
      const want = g.half ? ['shader-f16'] : [];
      if (opts.profile && adapter.features.has('timestamp-query')) want.push('timestamp-query');
      g.device = await adapter.requestDevice({ requiredFeatures: want });
      g.timing = want.includes('timestamp-query');
      g.dead = new Promise((_, no) => {
        g.device.lost.then((i) => { if (!g.closed) no(new Error('the graphics chip went away: ' + (i.message || i.reason))); });
        g.fail = (e) => no(e);
      });
      g.dead.catch(() => {});
      g.device.onuncapturederror = (e) => { g.problem = e.error.message; g.fail(new Error(e.error.message)); };
      g.vec = g.half ? 8 : 16; // bytes in a group of four
      g.slots = []; g.unpack = []; g.smalls = []; g.pipes = new Map(); g.stages = [];
      g.nets = {};
      const batch = { scrfd: 1, yolox_nano: 1, r50: 4, osnet_ain: 4, ...opts.batch };
      for (const name of Object.keys(files)) { const net = new Net(g, name, plan[name], files[name], batch[name]); net.plot(); g.nets[name] = net; }
      try { await Promise.race([g.make(), g.dead]); } catch (e) { g.close(); throw e; }
      return g;
    }
    close() { this.closed = true; this.device.destroy(); }

    pipe(kind, code) {
      if (!this.pipes.has(kind)) {
        const module = this.device.createShaderModule({ code: HEAD(this.half) + code, label: kind });
        const types = [...code.matchAll(/@binding\((\d+)\) var<storage, (read|read_write)>/g)];
        const layout = this.device.createBindGroupLayout({
          entries: [{ binding: 0, visibility: 4, buffer: { type: 'uniform' } },
            ...types.map(([, b, t]) => ({ binding: +b, visibility: 4, buffer: { type: t === 'read' ? 'read-only-storage' : 'storage' } }))],
        });
        this.pipes.set(kind, {
          layout, n: types.length,
          ready: this.device.createComputePipelineAsync({ label: kind, layout: this.device.createPipelineLayout({ bindGroupLayouts: [layout] }), compute: { module, entryPoint: 'main' } }),
        });
      }
      return this.pipes.get(kind);
    }

    /** Small lists of numbers (biases and such) share one buffer. fill: writes them, once the files are here. */
    small(length, fill) {
      const s = { at: 0, length, fill, bytes: Math.max(length, 4) * this.vec / 4 };
      this.smalls.push(s);
      return s;
    }

    async make() {
      const d = this.device, U = GPUBufferUsage, align = 256;
      const pad = (n) => Math.ceil(n / align) * align;
      const pipes = [this.pipe('weights', WEIGHTS)];
      for (const M of [2, 4]) if (this.unpack.some((u) => u.M === M)) pipes[M] = this.pipe('weights' + M, winoWeights(M));
      for (const net of Object.values(this.nets)) for (const k in net.files) net.files[k] = await net.files[k];
      const t0 = performance.now();
      let wSize = 0;
      for (const u of this.unpack) { u.out.at = wSize; wSize += pad(u.out.bytes); }
      this.weights = d.createBuffer({ size: wSize, usage: U.STORAGE });
      // small lists
      let sSize = 0;
      for (const s of this.smalls) { s.at = sSize; sSize += pad(s.bytes); }
      const small = d.createBuffer({ size: Math.max(sSize, align), usage: U.STORAGE, mappedAtCreation: true });
      {
        const all = small.getMappedRange();
        for (const s of this.smalls) {
          const list = new Float32Array(s.length);
          s.fill(list); s.fill = null; s.buffer = small;
          if (this.half) new Uint16Array(all, s.at, s.length).set(Uint16Array.from(list, toHalf)); else new Float32Array(all, s.at, s.length).set(list);
        }
        small.unmap();
      }
      for (const u of this.unpack) u.out.buffer = this.weights;
      const zeros = { buffer: d.createBuffer({ size: 16384, usage: U.STORAGE }), at: 0, bytes: 16384 };
      const none = { buffer: d.createBuffer({ size: align, usage: U.STORAGE }), at: 0, bytes: align };
      for (const s of this.slots) s.buffer = d.createBuffer({ size: pad(s.size), usage: U.STORAGE });
      // steps
      const steps = Object.values(this.nets).flatMap((n) => n.steps);
      const uni = new ArrayBuffer((steps.length + this.unpack.length) * align);
      const numbers = (i, m) => {
        const u = new Uint32Array(uni, i * align, 16), f = new Float32Array(uni, i * align + 64, 8);
        ['cs', 'hi', 'wi', 'os', 'ho', 'wo', 'nz', 'pad', 'act', 'add', 'k', 's'].forEach((k, j) => { u[j] = m[k] || 0; });
        if (m.e) u.set(m.e, 12);
        if (m.f) f.set(m.f, 0);
        if (m.g) f.set(m.g, 4);
      };
      const uniform = d.createBuffer({ size: uni.byteLength, usage: U.UNIFORM | U.COPY_DST });
      const group = (i, layout, list) => d.createBindGroup({
        layout, entries: [{ binding: 0, resource: { buffer: uniform, offset: i * align, size: 96 } },
          ...list.map((b, j) => ({ binding: j + 1, resource: { buffer: b.buffer, offset: b.at || 0, size: b.bytes || b.buffer.size } }))],
      });
      // the weights go over in portions, so the page never holds everything twice
      let i = steps.length;
      const wp = await Promise.all(Array.from(pipes, (x) => x && x.ready)), PORTION = 16 << 20;
      for (let a = 0; a < this.unpack.length;) {
        let b = a, size = 0;
        while (b < this.unpack.length && (b === a || size + pad(this.unpack[b].size) <= PORTION)) { this.unpack[b].at = size; size += pad(this.unpack[b].size); b++; }
        const raw = d.createBuffer({ size, usage: U.STORAGE, mappedAtCreation: true }), all = new Uint8Array(raw.getMappedRange());
        const part = this.unpack.slice(a, b);
        for (const u of part) { all.set(u.read(), u.at); u.read = null; }
        raw.unmap();
        const first = i;
        for (const u of part) {
          numbers(i++, { cs: u.cs, os: u.os, s: u.Q, pad: u.lay, nz: u.count, act: u.bytes ? 1 : 0, add: u.dw, k: u.kk, e: [u.co, u.ci, u.at / 4 + u.bytes, u.at / 4] });
        }
        d.queue.writeBuffer(uniform, first * align, uni, first * align, (i - first) * align);
        const enc = d.createCommandEncoder(), pass = enc.beginComputePass();
        part.forEach((u, j) => {
          pass.setPipeline(wp[u.M || 0]);
          pass.setBindGroup(0, group(first + j, pipes[u.M || 0].layout, [{ buffer: raw }, u.out]));
          const n = Math.ceil(u.count / GROUP), w = Math.min(n, 65535);
          pass.dispatchWorkgroups(w, Math.ceil(n / w));
        });
        pass.end();
        d.queue.submit([enc.finish()]);
        raw.destroy(); // once that is done
        a = b;
      }
      this.unpack = null;
      steps.forEach((s, j) => numbers(j, s.dims));
      d.queue.writeBuffer(uniform, 0, uni, 0, steps.length * align);
      this.uniform = uniform; this.uni = uni;
      let j = 0;
      for (const net of Object.values(this.nets)) {
        net.files = null;
        const input = { buffer: d.createBuffer({ size: pad(net.inBytes * net.batch), usage: U.STORAGE | U.COPY_DST }) };
        const answers = { buffer: d.createBuffer({ size: pad(net.answers), usage: U.STORAGE | U.COPY_SRC | U.COPY_DST }) };
        net.input = input.buffer; net.out = answers.buffer;
        for (const s of net.steps) {
          const list = s.buffers.map((b) => (b === 'input' ? input : b === 'answers' ? answers : b === 'zeros' ? zeros : !b ? none : b.slot ? { buffer: b.slot.buffer } : b));
          s.at = j; s.group = group(j++, s.pipe.layout, list);
          s.buffers = null;
        }
      }
      for (const s of steps) s.ready = await s.pipe.ready;
      this.madeMs = Math.round(performance.now() - t0);
      this.bytes = { weights: wSize, memory: this.slots.reduce((a, s) => a + pad(s.size), 0) };
    }

    /** Runs networks one after another in one go. jobs: [{ net: 'r50', input: RGBA bytes, n: pictures }]
     *  Returns one Float32Array per job: the kept rows as [row number, columns...] for the finders, or n x 512. */
    async run(jobs, all = false) {
      const d = this.device, q = d.queue, list = jobs.map((j) => ({ ...j, net: this.nets[j.net], n: j.n || 1 }));
      let size = 0;
      for (const j of list) { j.at = size; j.size = j.net.size(j.n, all); size += Math.ceil(j.size / 256) * 256; }
      const stage = this.stage(size);
      if (all) this.limit(list, 0);
      let enc = d.createCommandEncoder(), pass = null, used = 0;
      const send = () => { if (pass) { pass.end(); pass = null; } q.submit([enc.finish()]); used = 0; };
      for (const j of list) {
        q.writeBuffer(j.net.input, 0, j.input.buffer || j.input, j.input.byteOffset || 0, j.net.inBytes * j.n);
        if (j.net.keep) enc.clearBuffer(j.net.out, 0, 4);
        for (let from = 0; from < j.net.steps.length;) { // in portions, so the screen can be drawn in between
          const to = Math.min(from + (j.net.name === 'r50' ? 12 : 64), j.net.steps.length);
          if (!pass) pass = enc.beginComputePass();
          j.net.encode(pass, j.n, from, to);
          from = to;
          if (from < j.net.steps.length || j !== list[list.length - 1]) { if (from === j.net.steps.length) { pass.end(); pass = null; enc.copyBufferToBuffer(j.net.out, 0, stage.buffer, j.at, j.size); } send(); enc = d.createCommandEncoder(); }
        }
      }
      if (pass) { pass.end(); pass = null; }
      const l = list[list.length - 1];
      enc.copyBufferToBuffer(l.net.out, 0, stage.buffer, l.at, l.size);
      send();
      if (all) this.limit(list, 1);
      await Promise.race([stage.buffer.mapAsync(1, 0, size), this.dead]);
      const got = stage.buffer.getMappedRange(0, size);
      const out = list.map((j) => {
        if (!j.net.keep) return new Float32Array(got.slice(j.at + 4, j.at + j.size));
        if (all) return new Float32Array(got.slice(j.at + 4, j.at + j.size));
        const cols = j.net.plan.cols + 1, n = Math.min(new Uint32Array(got, j.at, 1)[0], j.net.keep);
        return new Float32Array(got.slice(j.at + 4, j.at + 4 + n * cols * 4));
      });
      stage.buffer.unmap(); stage.free = true;
      return out;
    }
    /** Switches "only the rows above the limit" off and on again: the self-check wants to see everything. */
    limit(list, on) {
      for (const j of list) for (const s of j.net.steps) if (s.kind === 'rows' && j.net.keep) this.device.queue.writeBuffer(this.uniform, s.at * 256 + 32, new Uint32Array([on]));
    }
    stage(size) {
      let s = this.stages.find((x) => x.free && x.buffer.size >= size);
      if (!s) { s = { buffer: this.device.createBuffer({ size: Math.max(size, 1 << 17), usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }) }; this.stages.push(s); }
      s.free = false;
      return s;
    }

    /** How long every step takes (desktop browsers only). */
    async profile(name, input, n = 1) {
      const net = this.nets[name], d = this.device, N = net.steps.length;
      const set = d.createQuerySet({ type: 'timestamp', count: N * 2 });
      const a = d.createBuffer({ size: N * 16, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC }), b = d.createBuffer({ size: N * 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
      d.queue.writeBuffer(net.input, 0, input.buffer || input, input.byteOffset || 0, net.inBytes * n);
      const enc = d.createCommandEncoder();
      for (let i = 0; i < N; i++) {
        const pass = enc.beginComputePass({ timestampWrites: { querySet: set, beginningOfPassWriteIndex: i * 2, endOfPassWriteIndex: i * 2 + 1 } });
        net.encode(pass, n, i, i + 1); pass.end();
      }
      enc.resolveQuerySet(set, 0, N * 2, a, 0); enc.copyBufferToBuffer(a, 0, b, 0, N * 16);
      d.queue.submit([enc.finish()]);
      await b.mapAsync(1);
      const t = new BigInt64Array(b.getMappedRange());
      return net.steps.map((s, i) => ({ i, kind: s.kind, ms: Number(t[i * 2 + 1] - t[i * 2]) / 1e6, d: s.dims }));
    }
  }

  /** The test picture lab/make_gpu.py asked the original networks about. */
  Gpu.testPicture = (w, h, n = 1) => {
    const out = new Uint8Array(w * h * 4 * n);
    let o = 0;
    for (let f = 0; f < n; f++) for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      for (let c = 0; c < 3; c++) out[o++] = Math.floor(127.5 + 127.4 * Math.sin(x * 0.11 + y * 0.03 + c + f) * Math.cos(y * 0.07 - x * 0.02 - c * 0.5 + f));
      out[o++] = 255;
    }
    return out;
  };
  self.Gpu = Gpu;
})();
