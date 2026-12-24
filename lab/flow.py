"""Uses the app like a person would, in a phone-sized browser on this PC, and also breaks it on purpose.

    python lab/flow.py [chromium|webkit] [test names...]        (the app must be served on http://localhost:8765)

Normal use:   first (first visit), pick (file picker), name, send, more (add more photos), settings
Broken phone: crash (page was closed mid-scan), hang (scanner stops answering), throw (scanner fails on a photo),
              badphoto (one photo always kills it), gpufail, gpuwrong (graphics chip miscounts), offline
"""
import asyncio, json, os, sys, time
from playwright.async_api import async_playwright

ARGS = sys.argv[1:]
BROWSER = ARGS[0] if ARGS and ARGS[0] in ('chromium', 'webkit') else 'chromium'
ONLY = [a for a in ARGS if a not in ('chromium', 'webkit')]
URL = os.environ.get('APP', 'http://localhost:8765/')
PHOTOS = os.environ.get('PHOTOS', 'testphotos')
HERE = os.path.dirname(os.path.abspath(__file__))
SHOTS = os.environ.get('SHOTS', '')
results = []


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
        return await self.js("""() => { const S = window.__ab3ath.S; return { mode: S.engine.mode, stats: S.engine.stats, screen: S.screen, photos: S.photos.length,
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
        check('page uses several cores on the first visit', i['isolated'] and i['stats']['threads'] > 1, f"isolated {i['isolated']}, threads {i['stats'] and i['stats']['threads']}")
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
        check('report', 'cpu mode' in rep and 'plain runtime' in rep)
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
        mode = (await p.info())['mode']
        await p.js("(m) => localStorage.setItem('ab3ath:flight', JSON.stringify({ phase: 'scan', mode: m, ua: navigator.userAgent, away: false }))", mode)
        # open the page again without the "closed on purpose" note overwriting ours
        await p.pg.add_init_script("if (sessionStorage.getItem('t') !== '1') { sessionStorage.setItem('t', '1'); localStorage.setItem('ab3ath:flight', JSON.stringify({ phase: 'scan', mode: '%s', ua: navigator.userAgent, away: false })); }" % mode)
        await p.open('?x')
        i = await p.info(); await p.shot('after-crash')
        check('moved to a lighter mode', i['mode'] == {'gpu': 'cpu', 'cpu': 'safe'}[mode], f"{mode} -> {i['mode']}")
        check('says what happened', 'lighter mode' in i['toast'], i['toast'])
        await p.pick(p.files('meetup')); await p.done(); i = await p.info()
        check('scan works in the lighter mode', i['ok'] == 7 and len(i['main']) == 6, i['main'])
        check('one core, one photo at a time', i['stats']['threads'] == 1, i['stats'])
        # a normal reload is not a crash
        await p.pg.reload(); await p.ready(); j = await p.info()
        check('reloading is not a crash', j['mode'] == i['mode'] and 'closed the page' not in ' '.join(j['log']), j['mode'])


async def t_hang(b):
    print('the scanner stops answering at photo 4')
    async with Phone(b, service_workers='block') as p:
        await patched(p, 'async function analyse(dec) {', 'let __n = 0;\nasync function analyse(dec) {\n  if (++__n === 4) await new Promise(() => {});')
        await p.open('?mode=cpu'); await p.pick(p.files('party', 12))
        await p.pg.wait_for_function('window.__ab3ath.S.scan.done >= 3', timeout=120000)
        await p.js('() => { window.__ab3ath.S.engine.quiet = 88; }')
        # every restarted scanner hangs again at its own 4th photo
        for _ in range(4):
            await p.pg.wait_for_timeout(4000)
            await p.js("() => { const S = window.__ab3ath.S; if (S.scan.running && S.engine.state === 'ready') S.engine.quiet = Math.max(S.engine.quiet, 88); }")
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


async def t_badphoto(b):
    print('one photo always kills the scanner')
    async with Phone(b, service_workers='block') as p:
        await patched(p, 'const load = (i) => decode(files[i])', "const load = (i) => (files[i].size === __BAD__ ? Promise.resolve({ work: null, w: 1, h: 1 }) : decode(files[i]))".replace('__BAD__', str(os.path.getsize(p.files('party')[4]))))
        await p.open('?mode=cpu'); await p.pick(p.files('party', 9)); await p.done(); i = await p.info()
        check('the other photos are fine', i['ok'] == 8 and i['bad'] == 1, f"ok {i['ok']} bad {i['bad']}")
        check('one bad photo does not slow the phone down for good', i['mode'] == 'cpu', [l[:120] for l in i['log'][-6:]])
        check('no photo counted twice', i['dup'] == 0)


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
        await patched(p, "function checkError(data, rows, want) {", "function checkError(data, rows, want) {\n  if (self.__gpu) data = data.map((v, i) => v + Math.sin(i));")
        await p.ctx.unroute('**/engine/worker.js*')
        async def handle(route):
            r = await route.fetch(); body = await r.text()
            body = body.replace("function checkError(data, rows, want) {", "function checkError(data, rows, want) {\n  if (self.__gpu) data = data.map((v, i) => v + Math.sin(i));")
            body = body.replace("  oneAtATime = opts.mode === 'safe';", "  oneAtATime = opts.mode === 'safe'; self.__gpu = opts.mode === 'gpu';")
            await route.fulfill(response=r, body=body)
        await p.ctx.route('**/engine/worker.js*', handle)
        await p.open(); i = await p.info()
        check('caught before any photo', i['mode'] == 'cpu' and any('wrong numbers' in l for l in i['log']), i['log'])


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
