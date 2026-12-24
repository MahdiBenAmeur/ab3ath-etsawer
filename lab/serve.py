"""Serves folders for tests on this PC: python lab/serve.py 8766=path/to/live 8767=path/to/new
Python's own `http.server` turns connections away when a few browsers arrive at the same moment; this one does not."""
import sys, threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer


class Quiet(SimpleHTTPRequestHandler):
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.json': 'application/json', '.webmanifest': 'application/manifest+json'}
    def log_message(self, *a): pass


class Server(ThreadingHTTPServer):
    request_queue_size = 256
    daemon_threads = True


for arg in sys.argv[1:]:
    port, folder = arg.split('=', 1)
    s = Server(('127.0.0.1', int(port)), partial(Quiet, directory=folder))
    threading.Thread(target=s.serve_forever).start()
    print('serving', folder, 'on', port, flush=True)
