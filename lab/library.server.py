"""library.server.py [port]: the runtime from the internet, fetched once however bad the connection is, and kept in memory (never on the disk)
for the runs of flow.py. Start it, then give flow.py LIB=http://127.0.0.1:<port>"""
import gzip, sys, threading, time, urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8790
OLD, NEW = '/npm/onnxruntime-web@1.18.0/dist/', '/npm/onnxruntime-web@1.31.1/dist/'
FIRST = [OLD + 'ort.wasm.min.js', OLD + 'ort-wasm-simd.wasm', NEW + 'ort.wasm.min.js', NEW + 'ort-wasm-simd-threaded.mjs', NEW + 'ort-wasm-simd-threaded.wasm']
have, locks = {}, {}
def get(path):
    with locks.setdefault(path, threading.Lock()):
        for k in range(400):
            if path in have: return have[path]
            host = 'https://cdn.jsdelivr.net' if k % 2 == 0 else 'https://unpkg.com'
            try:
                with urllib.request.urlopen(urllib.request.Request(host + (path if k % 2 == 0 else path[4:]), headers={'Accept-Encoding': 'gzip', 'User-Agent': 'test'}), timeout=20) as r:
                    body, t = b'', time.time()
                    while True:
                        part = r.read(65536)
                        if not part: break
                        body += part
                        if time.time() - t > 240: raise TimeoutError('too slow')
                    if r.headers.get('Content-Length') and int(r.headers['Content-Length']) != len(body): raise OSError('broke off')
                    have[path] = (gzip.decompress(body) if r.headers.get('Content-Encoding') == 'gzip' else body, r.headers.get('Content-Type', 'application/octet-stream'))
                    print(path, len(have[path][0]), 'bytes', flush=True)
            except Exception as e: print(path, 'again', repr(e)[:90], flush=True); time.sleep(2)
class H(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == '/ready': body, kind = str(all(p in have for p in FIRST)).encode(), 'text/plain'
        else: body, kind = get(self.path.split('?')[0]) or (b'', 'text/plain')
        self.send_response(200 if body else 504); self.send_header('Content-Type', kind); self.send_header('Content-Length', str(len(body))); self.send_header('Access-Control-Allow-Origin', '*'); self.end_headers(); self.wfile.write(body)
    def log_message(self, *a): pass
for p in FIRST: threading.Thread(target=get, args=(p,), daemon=True).start()
ThreadingHTTPServer(('127.0.0.1', PORT), H).serve_forever()
