"""Uses the app like a person would, in a phone-sized browser on this PC, and also breaks it on purpose.

    python lab/flow.py [chromium|webkit] [test names...]        (the app must be served on http://localhost:8765)

Normal use:   first (first visit), pick (file picker), name, send, more (add more photos), settings
              during (add photos in the middle of a scan)
Broken phone: crash (page was closed mid-scan), hang (scanner stops answering), throw (scanner fails on a photo),
              memory (room for one scanner only), nosave (previews cannot be saved), badphoto (one photo always kills it),
              gpufail, gpuwrong (graphics chip miscounts), offline, badwifi (pauses, breaks and login pages)
"""
import asyncio, json, os, sys, threading, time
from collections import Counter
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from playwright.async_api import async_playwright

ARGS = sys.argv[1:]
BROWSER = ARGS[0] if ARGS and ARGS[0] in ('chromium', 'webkit') else 'chromium'
ONLY = [a for a in ARGS if a not in ('chromium', 'webkit')]
URL = os.environ.get('APP', 'http://localhost:8765/')
PHOTOS = os.environ.get('PHOTOS', 'testphotos')
HERE = os.path.dirname(os.path.abspath(__file__))
SHOTS = os.environ.get('SHOTS', '')
results = []
LANES = 2 if BROWSER == 'webkit' else 4  # this WebKit has no OffscreenCanvas, like an iPhone before iOS 16.4: two scanners


def check(name, ok, info=''):
    results.append((name, bool(ok), info))
    print(('  ok    ' if ok else '  FAIL  ') + name + (f'   [{info}]' if info != '' else ''), flush=True)


class Phone:
    """One fresh phone: own storage, own cache."""
    def __init__(self, browser, **kw):
        self.b, self.kw = browser, kw

    async def __aenter__(self):
        self.ctx = await self.b.new_context(viewport={'width': 390, 'height': 844}, **self.kw)
        self.errs = []
        await self.new_page()
        return self

    async def new_page(self):
        self.pg = await self.ctx.new_page()
        self.pg.on('pageerror', lambda e: self.errs.append(str(e)))
        await self.pg.add_init_script("navigator.share = async (d) => { (window.__shared = window.__shared || []).push(d.files.map(f => f.name)); }; navigator.canShare = () => true;")

    async def __aexit__(self, *a):
        try: await self.ctx.unroute_all(behavior='ignoreErrors')
        except Exception: pass
        await self.ctx.close()

    async def open(self, q='', ready=True):
        await self.pg.goto(URL + q)
        await self.pg.wait_for_function('window.__ab3ath && true', timeout=30000)
        if ready: await self.ready()

    async def ready(self):
        await self.pg.wait_for_function("window.__ab3ath && window.__ab3ath.S.engine.state !== 'loading' && window.__ab3ath.S.engine.state", timeout=240000)

    async def js(self, code, arg=None):
        return await self.pg.evaluate(code, arg)

    def files(self, st, n=None, start=0):
        d = os.path.join(PHOTOS, st)
        return [os.path.join(d, f) for f in sorted(os.listdir(d))][start:(start + n) if n else None]

    async def pick(self, paths, button='#pick'):
        async with self.pg.expect_file_chooser() as fc:
            await self.pg.locator(button).click()
        await (await fc.value).set_files(paths)

    async def done(self, timeout=300000):
        await self.pg.wait_for_function("window.__ab3ath.S.screen === 'results' && !window.__ab3ath.S.scan.running", timeout=timeout)
        await self.pg.wait_for_timeout(700)

    async def info(self):
        return await self.js("""() => { const S = window.__ab3ath.S; return { mode: S.engine.mode, way: S.engine.way, stats: S.engine.stats, screen: S.screen, photos: S.photos.length,
          ok: S.photos.filter(p => p.thumbUrl).length, bad: S.photos.filter(p => p.error).length, faces: S.instances.filter(i => i.face).length,
          dup: S.instances.length - new Set(S.instances.map(i => i.photoId + ':' + (i.face ? 'f' + i.face.box.map(Math.round) : 'b' + i.body.box.map(Math.round)))).size,
          main: [...document.querySelectorAll('#people-list .row .meta')].map(e => e.textContent), title: document.getElementById('results-title').textContent,
          text: document.getElementById('engine-text').textContent, toast: document.getElementById('toast').textContent, log: S.log.slice(-14), isolated: window.crossOriginIsolated }; }""")

    async def shot(self, name):
        if SHOTS: await self.pg.screenshot(path=os.path.join(SHOTS, f'{BROWSER}-{name}.png'))


async def patched(phone, find, put):
    """Serve the scanner with a fault built in."""
    async def handle(route):
        r = await route.fetch(); body = await r.text()
        assert find in body, 'patch point not found: ' + find
        await route.fulfill(response=r, body=body.replace(find, put))
    await phone.ctx.route('**/engine/worker.js*', handle)


async def t_first(b):
    print('first visit, then normal use')
    async with Phone(b) as p:
        await p.open('?mode=cpu')
        i = await p.info()
        check('scanner ready', i['stats'], (i['stats'] or {}) if i['stats'] else i['log'])
        await p.pg.wait_for_function('window.__ab3ath.S.engine.crew.filter(l => l.ready).length === %d' % LANES, timeout=60000)
        check('scanners side by side on the first visit', True, LANES)
        await p.shot('home')
        await p.pick(p.files('meetup')); await p.done()
        i = await p.info(); await p.shot('results')
        check('all photos checked', i['ok'] == 7 and not i['bad'], i['title'])
        check('6 people found', len(i['main']) == 6, i['main'])
        check('nobody counted twice', i['dup'] == 0)
        # name someone in the row
        await p.pg.locator('#people-list .row-name').nth(0).click(); await p.pg.wait_for_timeout(300)
        await p.pg.keyboard.type('Sara'); await p.pg.keyboard.press('Enter'); await p.pg.wait_for_timeout(1000)
        names = await p.js("() => [...document.querySelectorAll('#people-list .row-name')].map(e => e.textContent)")
        saved = await p.js("() => window.__ab3ath.S.people.map(x => x.name)")
        check('naming saves', names[0] == 'Sara' and saved == ['Sara'], names)
        # send
        await p.pg.locator('#people-list .pill').nth(0).click(); await p.pg.wait_for_timeout(700)
        sh = await p.js('() => window.__shared')
        check('sending hands over the photos', sh and len(sh[0]) == 7, sh and len(sh[0]))
        # add more
        await p.pick(p.files('meetup', 3), '#add-more'); await p.pg.wait_for_timeout(300); await p.done()
        i = await p.info()
        check('adding more photos', i['photos'] == 10 and i['ok'] == 10, i['title'])
        # settings and report
        await p.pg.locator('#open-settings').click(); await p.pg.wait_for_timeout(400); await p.shot('settings')
        rep = await p.js("() => document.getElementById('st-report').textContent")
        check('report', 'cpu mode' in rep and 'single runtime' in rep and f'{LANES} side by side' in rep)
        check('no errors', not p.errs, p.errs)
        # the saved person is recognised on the next visit
        await p.open('?mode=cpu'); await p.pick(p.files('meetup')); await p.done()
        names = await p.js("() => [...document.querySelectorAll('#people-list .row-name')].map(e => e.textContent)")
        check('remembered next time', 'Sara' in names, names)
        i = await p.info(); check('runtime came from the phone\'s storage', i['stats']['downloadMs'] < 4000, i['stats'])


async def t_crash(b):
    print('the phone closed the page in the middle of a scan')
    async with Phone(b) as p:
        await p.open('?x')
        way = (await p.info())['way']
        # open the page again without the "closed on purpose" note overwriting ours
        await p.pg.add_init_script("if (sessionStorage.getItem('t') !== '1') { sessionStorage.setItem('t', '1'); localStorage.setItem('ab3ath:flight', JSON.stringify({ phase: 'scan', way: '%s', running: %d, ua: navigator.userAgent, away: false })); }" % (way, LANES))
        await p.open('?x')
        i = await p.info(); await p.shot('after-crash')
        check('moved to a lighter mode', i['way'] == {'gpu': f'cpu x{LANES}', 'cpu x4': 'cpu x2', 'cpu x2': 'cpu x1'}[way], f"{way} -> {i['way']}")
        check('says what happened', 'lighter mode' in i['toast'], i['toast'])
        await p.pick(p.files('meetup')); await p.done(); i = await p.info()
        check('scan works in the lighter mode', i['ok'] == 7 and len(i['main']) == 6, i['main'])
        check('half the scanners', i['stats']['lanes'] == LANES // 2, i['stats'])
        # a normal reload is not a crash
        await p.pg.reload(); await p.ready(); j = await p.info()
        check('reloading is not a crash', j['way'] == i['way'] and 'closed the page' not in ' '.join(j['log']), j['way'])


async def t_hang(b):
    print('every scanner stops answering at its third photo')
    async with Phone(b, service_workers='block') as p:
        await patched(p, 'async function analyse(dec) {', 'let __n = 0;\nasync function analyse(dec) {\n  if (++__n === 3) await new Promise(() => {});')
        await p.open('?mode=cpu&lanes=2'); await p.pick(p.files('party', 12))
        await p.pg.wait_for_function('window.__ab3ath.S.scan.done >= 4', timeout=120000)
        for _ in range(40): # nobody waits 90 s for a test
            if not await p.js('() => window.__ab3ath.S.scan.running'): break
            await p.pg.wait_for_timeout(1500)
            await p.js("() => { for (const l of window.__ab3ath.S.engine.crew) if (l.ready && l.busy.length && l.quiet >= 6) l.quiet = 88; }")
        await p.done(); i = await p.info()
        check('finished anyway', i['ok'] == 12, f"{i['ok']} of 12, bad {i['bad']}")
        check('no photo counted twice', i['dup'] == 0); check('log', any('stopped at photo' in l for l in i['log']), i['log'][-6:])


async def t_throw(b):
    print('the scanner fails at every third photo')
    async with Phone(b, service_workers='block') as p:
        await patched(p, 'async function analyse(dec) {', "async function analyse(dec) {\n  if ((self.__k = (self.__k || 0) + 1) === 3) throw new Error('Device is lost');")
        await p.open('?mode=cpu'); await p.pick(p.files('party', 8)); await p.done(); i = await p.info()
        check('all photos checked', i['ok'] == 8 and i['bad'] == 0, i['log'][-5:])
        check('no photo counted twice', i['dup'] == 0)


async def t_memory(b):
    print('no memory for more than one scanner')
    async with Phone(b, service_workers='block') as p:
        # with more than one side by side, every scanner runs out at its second photo
        async def handle(route):
            r = await route.fetch(); body = await r.text()
            body = body.replace('async function analyse(dec) {', "self.__k = 0;\nasync function analyse(dec) {\n  if (sideBySide && ++self.__k > 1) throw new RangeError('Out of memory');")
            await route.fulfill(response=r, body=body)
        await p.ctx.route('**/engine/worker.js*', handle)
        await p.open('?mode=cpu'); await p.pick(p.files('party', 9)); await p.done(); i = await p.info()
        check('all photos checked, none blamed', i['ok'] == 9 and i['bad'] == 0, i['log'][-7:])
        check('went on with one', i['way'] == 'cpu x1', i['way'])
        check('no photo counted twice', i['dup'] == 0)


async def t_nosave(b):
    print('the browser cannot save small pictures')
    async with Phone(b, service_workers='block') as p:
        await patched(p, 'async function toPicture(c, quality) {', "async function toPicture(c, quality) {\n  c.convertToBlob = async () => { throw new DOMException('The encoding operation (either encoded or decoding) failed.', 'EncodingError'); };")
        await p.open('?mode=cpu'); await p.pick(p.files('meetup')); await p.done(); i = await p.info(); await p.shot('nosave')
        check('all photos checked', i['ok'] == 7 and i['bad'] == 0 and len(i['main']) == 6, i['log'][-4:])
        seen = await p.js("""async () => { const S = window.__ab3ath.S; const size = (u) => new Promise((ok) => { const m = new Image(); m.onload = () => ok(m.naturalWidth + 'x' + m.naturalHeight); m.onerror = () => ok('broken'); m.src = u; });
            return [...await Promise.all(S.photos.map(x => size(x.thumbUrl))), ...[...document.querySelectorAll('#people-list img')].map(m => m.complete && m.naturalWidth ? 'ok' : 'broken')]; }""")
        check('the pictures show anyway', len(seen) >= 13 and 'broken' not in seen, seen)


async def t_badphoto(b):
    print('one photo always kills the scanner')
    async with Phone(b, service_workers='block') as p:
        await patched(p, 'async function decode(file) {', "async function decode(file) {\n  if (file.size === __BAD__) return { work: null, w: 1, h: 1, ms: 0 };".replace('__BAD__', str(os.path.getsize(p.files('party')[4]))))
        await p.open('?mode=cpu'); await p.pick(p.files('party', 9)); await p.done(); i = await p.info()
        check('the other photos are fine', i['ok'] == 8 and i['bad'] == 1, f"ok {i['ok']} bad {i['bad']}")
        check('one bad photo does not slow the phone down for good', i['way'] == f'cpu x{LANES}', [l[:120] for l in i['log'][-6:]])
        check('no photo counted twice', i['dup'] == 0)


# (inside the worker there is no graphics chip here, so the fake one is only seen by the page)
FAKE_GPU = "Object.defineProperty(navigator, 'gpu', { configurable: true, value: { requestAdapter: async () => ({}) } });"


async def t_gpufail(b):
    print('the graphics mode cannot start')
    async with Phone(b, service_workers='block') as p:
        await p.pg.add_init_script(FAKE_GPU)
        await patched(p, "  FACE_MODEL = opts.faceModel ||", "  if (opts.mode === 'gpu') throw new Error('no available backend found');\n  FACE_MODEL = opts.faceModel ||")
        await p.open(ready=False)
        await p.pick(p.files('meetup')); await p.done(); i = await p.info()
        check('moved to the processor by itself, scan went on', i['mode'] == 'cpu' and i['ok'] == 7, i['log'])
        await p.pg.reload(); await p.ready(); j = await p.info(); check('remembers it', j['mode'] == 'cpu')


async def t_gpuwrong(b):
    print('the graphics chip returns wrong numbers')
    async with Phone(b, service_workers='block') as p:
        await p.pg.add_init_script(FAKE_GPU)
        async def handle(route):
            r = await route.fetch(); body = await r.text()
            body = body.replace("function checkError(data, rows, want) {", "function checkError(data, rows, want) {\n  if (self.__gpu) data = data.map((v, i) => v + Math.sin(i));")
            # no graphics chip in this browser's worker: the processor plays the part
            body = body.replace("  await loadRuntime(opts);", "  self.__gpu = opts.mode === 'gpu'; await loadRuntime(self.__gpu ? { ...opts, mode: 'safe' } : opts);")
            assert '__gpu ?' in body
            await route.fulfill(response=r, body=body)
        await p.ctx.route('**/engine/worker.js*', handle)
        await p.open(); i = await p.info()
        check('caught before any photo', i['mode'] == 'cpu' and any('wrong numbers' in l for l in i['log']), i['log'])


async def t_during(b):
    print('photos added in the middle of a scan')
    async with Phone(b) as p:
        await p.open('?mode=cpu'); await p.pick(p.files('party', 10))
        await p.pg.wait_for_function('window.__ab3ath.S.scan.done >= 2', timeout=120000)
        await p.shot('scan'); await p.pick(p.files('meetup'), '#add-during'); await p.pg.wait_for_timeout(200)
        i = await p.info(); check('still the same scan', i['screen'] == 'scan' and i['photos'] == 17, i['photos'])
        await p.done(); i = await p.info()
        check('all of them checked', i['ok'] == 17 and i['bad'] == 0 and i['dup'] == 0, i['title'])
        check('in the order they were chosen', await p.js("() => { const a = window.__ab3ath.S.instances.map(x => x.photoId); return a.every((v, k) => !k || v >= a[k - 1]); }"))
        # stop in the middle keeps what was checked
        await p.pick(p.files('party', 12, 12), '#add-more'); await p.pg.wait_for_function('window.__ab3ath.S.scan.done >= 19', timeout=120000)
        await p.pg.locator('#stop-scan').click(); await p.done(); i = await p.info()
        check('stopping keeps the checked ones', 19 <= i['photos'] < 29 and i['ok'] == i['photos'], i['photos'])
        await p.pick(p.files('party', 4, 30), '#add-more'); n = i['photos']; await p.done(); i = await p.info()
        check('and scanning goes on after a stop', i['photos'] == n + 4 and i['ok'] == n + 4 and i['dup'] == 0, i['photos'])


async def t_offline(b):
    print('no connection on the first visit')
    async with Phone(b, service_workers='block') as p:
        await p.ctx.route('**/models/**', lambda r: r.abort())
        await p.open(ready=False)
        await p.pg.wait_for_function("window.__ab3ath.S.engine.state === 'error'", timeout=60000); i = await p.info(); await p.shot('offline')
        check('says so', 'connection' in i['text'], i['text'])
        await p.ctx.unroute('**/models/**')
        await p.js("() => window.dispatchEvent(new Event('online'))"); await p.ready(); i = await p.info()
        check('goes on when back online', i['stats'], i['text'])


class BadWifi(SimpleHTTPRequestHandler):
    """The app on a party's wifi: one file pauses for ever after 512 KB, one breaks off, one is answered by a login page."""
    protocol_version = 'HTTP/1.1'
    asked = []
    def log_message(self, *a): pass
    def do_GET(self):
        path = self.path.split('?')[0]; name = path.split('/')[-1]; full = os.path.join(os.environ.get('APPDIR') or os.path.dirname(os.path.abspath(PHOTOS)), path.lstrip('/') or 'index.html')
        if not os.path.isfile(full): self.send_error(404); return
        first = name not in [a[0] for a in self.asked]
        with open(full, 'rb') as f: data = f.read()
        start = int((self.headers.get('Range') or 'bytes=0-')[6:].split('-')[0]); part = data[start:]
        if '/models/' in path: self.asked.append((name, start))
        if name == 'yolox_nano.onnx' and first:
            part = b'<html>Welcome to the wifi. Please sign in.</html>'; self.send_response(200); self.send_header('Content-Type', 'text/html')
        else:
            self.send_response(206 if start else 200); self.send_header('Content-Type', self.guess_type(full))
            if start: self.send_header('Content-Range', f'bytes {start}-{len(data) - 1}/{len(data)}')
        self.send_header('Content-Length', str(len(part))); self.end_headers()
        try:
            if name == 'mbf.q8' and first: self.wfile.write(part[:524288]); self.wfile.flush(); time.sleep(45); self.close_connection = True; return
            if name == 'scrfd.onnx' and first: self.wfile.write(part[:1000000]); self.wfile.flush(); self.close_connection = True; self.connection.close(); return
            self.wfile.write(part)
        except OSError: pass


async def t_badwifi(b):
    print('bad wifi on the first visit')
    BadWifi.asked = []
    server = ThreadingHTTPServer(('127.0.0.1', 8791), BadWifi); server.daemon_threads = True; server.handle_error = lambda *a: None
    threading.Thread(target=server.serve_forever, daemon=True).start()
    global URL
    old, URL = URL, 'http://localhost:8791/'
    try:
        async with Phone(b) as p:
            t = time.time(); await p.open('?mode=cpu'); i = await p.info(); s = time.time() - t
            asked = BadWifi.asked
            check('starts anyway', i['stats'], i['log'] if not i['stats'] else f'{s:.0f} s')
            check('a pause costs seconds, not a minute', s < 40, f'{s:.0f} s')
            check('goes on from where it stopped', ('mbf.q8', 524288) in asked and Counter(n for n, _ in asked)['scrfd.onnx'] == 2, asked) # (WebKit forgets what came before a break)
            check('a login page is not a model', Counter(n for n, _ in asked)['yolox_nano.onnx'] == 2)
            await p.pg.wait_for_timeout(1500)
            kept = await p.js("""async () => { const o = {}; for (const c of await caches.keys()) if (!/shell/.test(c)) { const s = await caches.open(c); for (const r of await s.keys()) o[r.url.split('/').pop()] = (await (await s.match(r)).arrayBuffer()).byteLength; } return o; }""")
            check('saved on the phone', kept.get('mbf.q8') == 3500824 and kept.get('yolox_nano.onnx') == 3659407 and any(k.endswith('.wasm') for k in kept), kept)
            n = len(asked); await p.open('?mode=cpu'); i = await p.info()
            check('the next visit downloads nothing', len(asked) == n, asked[n:])
            await p.pick(p.files('meetup')); await p.done(); i = await p.info(); check('and works', i['ok'] == 7 and len(i['main']) == 6)
    finally:
        URL = old; server.shutdown()


async def main():
    async with async_playwright() as pw:
        b = await getattr(pw, BROWSER).launch()
        print(BROWSER, b.version)
        tests = {k[2:]: v for k, v in globals().items() if k.startswith('t_')}
        for name, fn in tests.items():
            if ONLY and name not in ONLY: continue
            t = time.time()
            try: await fn(b)
            except Exception as e: check(name + ' ran', False, repr(e)[:400])
            print(f'        ({time.time() - t:.0f} s)')
        await b.close()
    bad = [r for r in results if not r[1]]
    print(f'\n{len(results) - len(bad)} of {len(results)} checks passed' + (': FAILED ' + ', '.join(r[0] for r in bad) if bad else ''))
    sys.exit(1 if bad else 0)

asyncio.run(main())
