// Test server for the device lab. Serves one or more copies of the app the way GitHub Pages does (no special
// headers), adds the self-driving test script to the page, hands out test photos, and collects what the page reports.
//
//   node lab/server.mjs --root live=/path/to/app --root next=/path/to/app --photos /path/to/photos
//        --port 8443 --cert cert.pem --key key.pem --log out.jsonl [--http 8080]
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
let lastAsked = '';
const broken = new Set(), squeezed = {};

const args = process.argv.slice(2);
const opt = { root: {}, photos: '', port: 8443, http: 0, cert: '', key: '', log: '' };
for (let i = 0; i < args.length; i += 2) {
  const k = args[i].replace(/^--/, ''), v = args[i + 1];
  if (k === 'root') { const at = v.indexOf('='); opt.root[v.slice(0, at)] = path.resolve(v.slice(at + 1)); } else opt[k] = v;
}
const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.heic': 'image/heic', '.webp': 'image/webp',
  '.woff2': 'font/woff2', '.wasm': 'application/wasm', '.xml': 'application/xml', '.bin': 'application/octet-stream' };
const out = opt.log ? fs.createWriteStream(opt.log, { flags: 'a' }) : null;

function record(o) {
  const line = JSON.stringify({ at: new Date().toISOString(), ...o });
  if (out) out.write(line + '\n');
  console.log(line.length > 1800 ? line.slice(0, 1800) + '…' : line);
}

function handler(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const p = decodeURIComponent(url.pathname);
  if (req.method === 'POST' && p === '/lab/log') {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => { try { record(JSON.parse(body)); } catch (_) { record({ kind: 'bad-log', body: body.slice(0, 500) }); } res.writeHead(204); res.end(); });
    return;
  }
  if (p === '/lab/rest') { // which kind of answer does this browser take for the rest of a file?
    record({ kind: 'rest', run: url.searchParams.get('run'), data: { range: req.headers.range || '', takes: req.headers['accept-encoding'] || '' } });
    res.writeHead(204); res.end(); return;
  }
  if (p === '/lab/photos.json') {
    const want = url.searchParams.get('ext');
    const list = opt.photos ? fs.readdirSync(opt.photos).filter((f) => (want ? f.endsWith('.' + want) : /\.(jpe?g|png|heic|webp)$/i.test(f))).sort() : [];
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(list));
    return;
  }
  // odd: photos stored in every odd way (lab/odd.py). heic: the same as iPhones keep them (lab/heic.sh)
  const [, set, list] = p.match(/^\/lab\/(odd|heic)(\.json|\/)/) || [], dir = set && path.join(opt.photos || '.', '..', set);
  if (list === '.json') { res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [])); return; }
  let file = '';
  if (p.startsWith('/lab/photos/')) file = path.join(opt.photos, path.basename(p));
  else if (list === '/') file = path.join(dir, path.basename(p));
  else if (p.startsWith('/lab/')) file = path.join(here, path.basename(p));
  else {
    const [, name, ...rest] = p.split('/');
    const root = opt.root[name];
    if (root) { file = path.join(root, rest.join('/') || 'index.html'); if (!file.startsWith(root)) file = ''; }
  }
  if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); res.end('not found'); return; }
  const ext = path.extname(file).toLowerCase();
  const headers = { 'content-type': TYPES[ext] || 'application/octet-stream', 'cache-control': 'max-age=600', 'access-control-allow-origin': '*' };
  let body = fs.readFileSync(file);
  // the self-driving test goes into the page itself (only when asked for with ?lab=...)
  if (path.basename(file) === 'index.html' && url.searchParams.has('lab')) {
    body = Buffer.from(body.toString('utf8').replace('<head>', '<head><script src="/lab/early.js"></script>').replace('</body>', '<script src="/lab/autotest.js"></script></body>'));
    headers['cache-control'] = 'no-store';
    lastAsked = url.search;
  } else if (path.basename(file) === 'privacy.html') body = Buffer.from(body.toString('utf8').replaceAll('href="./"', `href="./${lastAsked}"`)); // the way back leads to the page that is being tested
  if (/gzip/.test(req.headers['accept-encoding'] || '') && /^(text|application\/(json|manifest))|svg/.test(headers['content-type'])) {
    body = zlib.gzipSync(body); headers['content-encoding'] = 'gzip';
  }
  // a version served under a name with an x at the end (livex, nextx) has a bad connection: the face model breaks off once, and the
  // rest of it is answered as GitHub does: in plain bytes, or as a piece of the compressed copy when the browser takes that
  if (/^\/[^/]*x\/models\/mbf\.q8$/.test(p)) {
    const from = +((req.headers.range || '').match(/^bytes=(\d+)-/) || [0, 0])[1], takes = req.headers['accept-encoding'] || '';
    record({ kind: 'model', run: new URLSearchParams(lastAsked).get('lab'), data: { from, takes } });
    if (!broken.has(p + lastAsked)) {
      broken.add(p + lastAsked);
      res.writeHead(200, { ...headers, 'content-length': body.length }); res.write(body.subarray(0, 2000000), () => setTimeout(() => res.destroy(), 300));
      return;
    }
    if (from) {
      const zip = /gzip/.test(takes) && (squeezed[p] = squeezed[p] || zlib.gzipSync(body)), all = zip || body;
      if (zip) headers['content-encoding'] = 'gzip';
      if (from >= all.length) { res.writeHead(416, { ...headers, 'content-range': `bytes */${all.length}`, 'content-length': 0 }); res.end(); return; }
      const part = all.subarray(from);
      res.writeHead(206, { ...headers, 'content-range': `bytes ${from}-${all.length - 1}/${all.length}`, 'content-length': part.length }); res.end(part);
      return;
    }
  }
  // a name with an s at the end (lives, nexts): the face model comes slowly, 200 KB every half second
  if (/^\/[^/]*s\/models\/mbf\.q8$/.test(p)) {
    const from = +((req.headers.range || '').match(/^bytes=(\d+)-/) || [0, 0])[1], part = body.subarray(from); let at = 0;
    record({ kind: 'model', run: new URLSearchParams(lastAsked).get('lab'), data: { from } });
    if (from) headers['content-range'] = `bytes ${from}-${body.length - 1}/${body.length}`;
    res.writeHead(from ? 206 : 200, { ...headers, 'content-length': part.length });
    const more = () => { if (res.destroyed) return; res.write(part.subarray(at, at + 200000)); at += 200000; if (at < part.length) setTimeout(more, 500); else res.end(); }; more();
    return;
  }
  headers['content-length'] = body.length;
  res.writeHead(200, headers);
  res.end(body);
}

if (opt.cert) https.createServer({ cert: fs.readFileSync(opt.cert), key: fs.readFileSync(opt.key) }, handler).listen(+opt.port, '0.0.0.0', () => console.log('https on', opt.port));
if (opt.http) http.createServer(handler).listen(+opt.http, '0.0.0.0', () => console.log('http on', opt.http));
