"""Uses the app like a person would, in a phone-sized browser on this PC, and also breaks it on purpose.

    python lab/flow.py [chromium|webkit] [test names...]        (the app must be served on http://localhost:8765)

Normal use:   first (first visit), pick (file picker), name, send, more (add more photos), settings
              during (add photos in the middle of a scan)
              kept, keptscan, kepttab, keptnot (the phone closed the page: the photos are still there)
Broken phone: crash (page was closed mid-scan), hang (scanner stops answering), throw (scanner fails on a photo),
              memory (room for one scanner only), nosave (previews cannot be saved), badphoto (one photo always kills it),
              gpufail, gpuwrong (graphics chip miscounts), offline, second (a visit without a connection), library (its server is not there), badwifi (pauses, breaks and login pages), lost and stuck (the app's own files), rest (memory given back)
Other browsers: cannotsend (Firefox, and the browsers inside other apps, cannot share photos), pickhint (a line for iPhones)
Our own graphics engine on the chip of this PC (CHANNEL=chromium): chip, chipgone, chiplost, chiphang, chipwrong, chipaway
iPhone originals (HEIC): copies (JPEG copies made for sending), badcopy (that fails, or kills the page), ownjpeg. This PC cannot open
              HEIC, so these are JPEGs that say they are HEIC; the real thing is tested on Macs (lab/open.html)
"""
import asyncio, gzip, json, os, re, sys, tempfile, threading, time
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
MODE = os.environ.get('MODE', 'cpu')  # for the tests 'second' and 'library': cpu, gpu (with CHANNEL=chromium) or safe
results = []
LANES = 2 if BROWSER == 'webkit' else 4  # this WebKit has no OffscreenCanvas, like an iPhone before iOS 16.4: two scanners


def check(name, ok, info=''):
    results.append((name, bool(ok), info))
    print(('  ok    ' if ok else '  FAIL  ') + name + (f'   [{info}]' if info != '' else ''), flush=True)


LIBRARY = {} # the runtime from the internet, kept in memory for this run: a bad connection of the PC once failed ten tests that have nothing to do with it
async def library(route):
    url = route.request.url.replace('https://unpkg.com/', 'https://cdn.jsdelivr.net/npm/') # both have the same files
    if route.request.method != 'GET' or 'range' in route.request.headers: return await route.fallback()
    async with LIBRARY.setdefault('lock ' + url, asyncio.Lock()):
        for k in range(12):
            if url in LIBRARY: break
            try:
                a = await route.fetch(url=url.replace('https://cdn.jsdelivr.net', os.environ['LIB']) if os.environ.get('LIB') else url, timeout=40000); body = await a.body()
                if a.ok: LIBRARY[url] = (a.status, {k: v for k, v in a.headers.items() if k.lower() not in ('content-encoding', 'content-length', 'transfer-encoding')}, body)
            except Exception as e:
                if 'closed' in str(e): return
                await asyncio.sleep(2)
    if url not in LIBRARY: return await route.abort()
    status, headers, body = LIBRARY[url]
    try: await route.fulfill(status=status, headers=headers, body=body)
    except Exception: pass # that phone is gone already


class Phone:
    """One fresh phone: own storage, own cache."""
    def __init__(self, browser, **kw):
        self.b, self.kw = browser, kw

    async def __aenter__(self):
        self.ctx = await self.b.new_context(viewport={'width': 390, 'height': 844}, **self.kw)
        await self.ctx.route(re.compile(r'^https://(cdn\.jsdelivr\.net|unpkg\.com)/'), library)
        self.errs = []
        await self.new_page()
        return self

    async def new_page(self):
        self.pg = await self.ctx.new_page()
        self.pg.on('pageerror', lambda e: self.errs.append(str(e)))
        # like the real ones: iPhones take any number of files, Chrome says yes to canShare and then refuses more than 10
        await self.pg.add_init_script("""navigator.share = async (d) => {
          if (d.files.length > 10 && /Chrome|Android/.test(navigator.userAgent) && !window.__takesMore) { (window.__refused = window.__refused || []).push(d.files.length); throw new DOMException('Permission denied', 'NotAllowedError'); }
          if (d.files.reduce((n, f) => n + f.size, 0) > 50 * 1048576 && /Chrome|Android/.test(navigator.userAgent)) { (window.__refused = window.__refused || []).push('too large'); throw new DOMException('Permission denied', 'NotAllowedError'); }
          (window.__shared = window.__shared || []).push(d.files.map(f => f.name)); }; navigator.canShare = () => true;""")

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
        if button == '#pick' and await self.js("() => window.__ab3ath.S.screen === 'results'"): await self.over() # the photos from before are still there
        async with self.pg.expect_file_chooser() as fc:
            await self.pg.locator(button).click()
        await (await fc.value).set_files(paths)

    async def over(self):
        await self.js("() => { window.confirm = () => true; document.getElementById('start-over').click(); }"); await self.pg.wait_for_function("window.__ab3ath.S.screen === 'home'"); await self.pg.wait_for_timeout(700)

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


PHOTO = ('async function analyse(dec) {', 'async function look(dec) {') # runs once for each photo (the second name: from build 61)


async def patched(phone, find, put, script='worker'):
    """Serve the scanner (or another worker) with a fault built in. find: part of one line, or a few to choose from. put: what comes
    instead, with @ for what was found."""
    async def handle(route):
        r = await route.fetch(); body = await r.text()
        found = [f for f in ((find,) if isinstance(find, str) else find) if f in body]
        if not found: check('the place for the fault is there', False, find) # an exception here would only leave the page waiting
        else: body = body.replace(found[0], put.replace('@', found[0], 1))
        await route.fulfill(response=r, body=body)
    await phone.ctx.route(f'**/engine/{script}.js*', handle)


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


def originals(paths):
    return [{'name': f'IMG_{1000 + i}.HEIC', 'mimeType': 'image/heic', 'buffer': open(f, 'rb').read()} for i, f in enumerate(paths)]

SHARES = """() => window.__ab3ath.S.photos.map(p => p.shareFile && [p.shareFile.name, p.shareFile.type, p.shareFile.size, p.file.size])"""
DISK = "navigator.storageBuckets ? (await navigator.storageBuckets.open('nights')).getDirectory() : navigator.storage.getDirectory()"
FOLDERS = """async () => { const out = {}; try { const root = await (""" + DISK + """); for await (const [n, d] of root.entries()) { out[n] = 0; if (d.keys) for await (const x of d.keys()) out[n]++; } } catch (e) { out.error = String(e); } return out; }"""

async def t_copies(b):
    print('originals from an iPhone: JPEG copies for sending')
    slow = lambda ms: ('async function copy(m) {', 'async function copy(m) {\n  await new Promise((r) => setTimeout(r, %d));' % ms, 'copies')
    can = BROWSER == 'chromium' # this WebKit has no OffscreenCanvas; the real ones that open HEIC do
    async with Phone(b, service_workers='block') as p:
        await patched(p, *slow(300))
        await p.open('?mode=cpu'); await p.pick(originals(p.files('meetup'))); await p.done(); i = await p.info()
        check('originals are scanned like any photo', i['ok'] == 7 and len(i['main']) == 6 and not i['bad'], i['main'])
        await p.pg.wait_for_function('window.__ab3ath.S.photos.every(x => x.shareFile)', timeout=60000)
        sh = await p.js(SHARES)
        if not can:
            check('no copies possible here: the originals go out', all(n.endswith('.heic') for n, *_ in sh), sh[0]); return
        check('every photo has a JPEG copy', [x[0] for x in sh] == [f'photo-00{k}.jpg' for k in range(1, 8)] and all(x[1] == 'image/jpeg' and x[2] > 20000 for x in sh), sh[:2])
        size = await p.js("""async () => { const out = []; for (const x of window.__ab3ath.S.photos) { const a = await createImageBitmap(x.file), b = await createImageBitmap(x.shareFile); out.push(a.width === b.width && a.height === b.height); } return out; }""")
        check('in full size', all(size), size)
        await p.pg.wait_for_timeout(500); f = await p.js(FOLDERS); check('kept on disk, not in memory', list(f.values()) == [15], f) # the photos, their copies, the notes
        check('nothing left to do', await p.js("() => window.__ab3ath.S.engine.flight.note === null"))
        rep = await p.js('() => window.__ab3ath.reportText()'); check('in the report', 'JPEG copies: 7 made' in rep, [l for l in rep.split('\n') if 'copies' in l])
        await p.pg.locator('#people-list .pill').nth(0).click(); await p.pg.wait_for_timeout(500)
        got = await p.js('() => window.__shared'); check('sent as JPEG', got and len(got[0]) == 7 and all(n.endswith('.jpg') for n in got[0]), got)
        # the next batch, then another visit
        await p.js("() => window.__ab3ath.go('home')"); await p.pg.wait_for_timeout(700)
        await p.pick(originals(p.files('meetup', 3))); await p.done(); await p.pg.wait_for_function('window.__ab3ath.S.photos.length === 3 && window.__ab3ath.S.photos.every(x => x.shareFile)', timeout=60000)
        await p.pg.wait_for_timeout(500); f = await p.js(FOLDERS); check('a new batch takes the place of the old one', list(f.values()) == [7], f)
        two = await p.ctx.new_page(); await two.goto(URL + '?mode=cpu'); await two.wait_for_timeout(4000)
        f = await p.js(FOLDERS); check('another tab leaves them alone', list(f.values()) == [7], f); await two.close()
        await p.over(); await p.js("async () => { await (await navigator.storage.getDirectory()).getDirectoryHandle('copies-1', { create: true }); localStorage.setItem('ab3ath:copiesLeft', 'true'); }")
        await p.open('?mode=cpu'); await p.pg.wait_for_timeout(1500)
        f = await p.js("async () => { const out = []; for await (const n of (await navigator.storage.getDirectory()).keys()) out.push(n); return out; }"); check('what older versions left is tidied up', f == [] and await p.js(FOLDERS) == {}, f)
        check('no errors', not p.errs, p.errs)
    async with Phone(b, service_workers='block') as p: # tapped before they are ready
        await patched(p, *slow(900))
        await p.open('?mode=cpu'); await p.js("() => { window.__made = []; const w = Worker.prototype.postMessage; Worker.prototype.postMessage = function (m, ...r) { if (m && m.id && m.file) window.__made.push(m.id); return w.call(this, m, ...r); }; }")
        await p.pick(originals(p.files('party', 12))); await p.done()
        rows = await p.js("() => { const { S } = window.__ab3ath; return [...document.querySelectorAll('.rows [data-anchor]')].map((li) => [+li.dataset.anchor, [...S.byInstance.get(+li.dataset.anchor).photos], S.photos.filter(x => !x.count).map(x => x.id)]); }")
        few = [k for k, r in enumerate(rows) if 2 <= len(set(r[1] + r[2])) <= 3 and k > 0][:1] or [len(rows) - 1]
        anchor, photos, empty = rows[few[0]]; want = set(photos + empty)
        before = await p.js('() => window.__made.length')
        if await p.js("() => !document.getElementById('others').open"): await p.js("() => { document.getElementById('others').open = true; }")
        pill = p.pg.locator(f'.rows [data-anchor="{anchor}"] .pill'); await pill.click(); await p.pg.wait_for_timeout(300)
        t = await pill.text_content(); await p.shot('getting-ready')
        check('the button says how far they are', t.endswith('%'), t)
        await p.pg.wait_for_function('window.__shared', timeout=20000)
        made = await p.js('() => window.__made'); got = await p.js('() => window.__shared[0]')
        need = want - set(made[:before]); check('they go first', set(made[before:before + len(need)]) == need and len(got) == len(want), f'{made} wanted {sorted(want)}, {before} made before')
        check('and the share sheet opens by itself', all(n.endswith('.jpg') for n in got), got)
    async with Phone(b, service_workers='block') as p: # it takes too long for one tap
        await patched(p, *slow(2500))
        await p.open('?mode=cpu'); await p.pick(originals(p.files('meetup', 4))); await p.done()
        await p.pg.locator('#send-all').click(); await p.pg.wait_for_timeout(300); await p.pg.locator('#send-all').click(); await p.pg.wait_for_timeout(400)
        t = await p.js("() => document.getElementById('send-all').textContent"); await p.shot('getting-ready-all'); check('the big button too', 'Getting ready' in t, t)
        await p.pg.wait_for_function('window.__ab3ath.S.photos.every(x => x.shareFile)', timeout=60000); await p.pg.wait_for_timeout(300)
        i = await p.info(); check('says when they are ready', 'Tap Send' in i['toast'], i['toast'])
        check('nothing was sent without a tap', not await p.js('() => window.__shared'))
        await p.pg.locator('#send-all').click(); await p.pg.wait_for_timeout(500)
        check('the next tap sends', len((await p.js('() => window.__shared'))[0]) == 4)


NO_SAVING = "'use strict'; OffscreenCanvas.prototype.convertToBlob = async () => { throw new DOMException('The encoding operation (either encoded or decoding) failed.', 'EncodingError'); };"
ALIKE = """async () => { const out = [], small = (x) => { const c = new OffscreenCanvas(160, 160), g = c.getContext('2d'); g.drawImage(x, 0, 0, 160, 160); return g.getImageData(0, 0, 160, 160).data; };
  for (const x of window.__ab3ath.S.photos) { const a = await createImageBitmap(x.file), b = await createImageBitmap(x.shareFile), p = small(a), q = small(b); let d = 0; for (let i = 0; i < p.length; i++) d += Math.abs(p[i] - q[i]); out.push([a.width === b.width && a.height === b.height, +(d / p.length).toFixed(2)]); } return out; }"""

async def t_ownjpeg(b):
    print('a browser that cannot save pictures (Safari 27 on macOS 26): the app writes the JPEG copies itself')
    if BROWSER != 'chromium': return # this WebKit has no OffscreenCanvas, and is tested on Macs
    async with Phone(b, service_workers='block') as p:
        await patched(p, "'use strict';", NO_SAVING, 'copies')
        await p.open('?mode=cpu'); await p.pick(originals(p.files('meetup') + p.files('party', 3))); await p.done()
        await p.pg.wait_for_function('window.__ab3ath.S.photos.every(x => x.shareFile)', timeout=60000)
        sh = await p.js(SHARES); check('every photo has a JPEG copy', len(sh) == 10 and all(x[0].endswith('.jpg') and x[1] == 'image/jpeg' and x[2] > 20000 for x in sh), sh[:2])
        a = await p.js(ALIKE); check('in full size, and looking the same', all(x[0] and x[1] < 2 for x in a), a)
        rep = await p.js('() => window.__ab3ath.reportText()'); check('in the report', '10 made (by the app' in rep, [l for l in rep.split('\n') if 'copies' in l])
        check('no errors', not p.errs, p.errs)


async def t_badcopy(b):
    print('JPEG copies go wrong')
    async with Phone(b, service_workers='block') as p:
        await patched(p, 'async function copy(m) {', "async function copy(m) {\n  if (m.id === 2) throw new Error('no picture');\n  if (m.id === 4) setTimeout(() => { throw new Error('dead'); });\n  if (m.id === 4) await new Promise(() => {});", 'copies')
        await p.open('?mode=cpu'); await p.pick(originals(p.files('meetup'))); await p.done()
        await p.pg.wait_for_function('window.__ab3ath.S.photos.every(x => x.shareFile)', timeout=60000)
        sh = await p.js(SHARES); names = [x[0] for x in sh]
        if BROWSER == 'chromium': check('two that fail go out as they are, the others as JPEG', names == ['photo-001.jpg', 'photo-002.heic', 'photo-003.jpg', 'photo-004.heic', 'photo-005.jpg', 'photo-006.jpg', 'photo-007.jpg'], names)
        way = (await p.info())['way']
        for expected in ('small', 'off'): # the page dies while copies are made
            await p.pg.add_init_script("if (sessionStorage.getItem('t') !== '%s') { sessionStorage.setItem('t', '%s'); localStorage.setItem('ab3ath:flight', JSON.stringify({ phase: 'copy', way: '%s', running: 1, ua: navigator.userAgent, away: false })); }" % (expected, expected, way))
            await p.open('?mode=cpu'); i = await p.info()
            how = await p.js("() => (JSON.parse(localStorage.getItem('ab3ath:copies')) || {}).how")
            check(f'the page died making copies: {expected}', how == expected and i['way'] == way and 'closed the page' in i['toast'], f"{how}, still {i['way']}")
            await p.pick(originals(p.files('meetup', 2))); await p.done(); await p.pg.wait_for_function('window.__ab3ath.S.photos.every(x => x.shareFile)', timeout=60000)
            sh = await p.js(SHARES); check('photos can be sent', len(sh) == 2 and (expected != 'off' or all(x[0].endswith('.heic') for x in sh)), sh)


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
        await patched(p, PHOTO, 'let __n = 0;\n@\n  if (++__n === 3) await new Promise(() => {});')
        await p.open('?mode=cpu&lanes=2'); await p.pick(p.files('party', 12))
        await p.pg.wait_for_function('window.__ab3ath.S.scan.done >= 4', timeout=120000)
        for _ in range(180): # nobody waits 90 s for a test
            if not await p.js('() => window.__ab3ath.S.scan.running'): break
            await p.pg.wait_for_timeout(1500)
            await p.js("() => { for (const l of window.__ab3ath.S.engine.crew) if (l.ready && l.busy.length && l.quiet >= 6) l.quiet = 88; }")
        await p.done(); i = await p.info()
        check('finished anyway', i['ok'] == 12, f"{i['ok']} of 12, bad {i['bad']}")
        check('no photo counted twice', i['dup'] == 0); check('log', any('stopped at photo' in l for l in i['log']), i['log'][-6:])


async def t_throw(b):
    print('the scanner fails at every third photo')
    async with Phone(b, service_workers='block') as p:
        await patched(p, PHOTO, "@\n  if ((self.__k = (self.__k || 0) + 1) === 3) throw new Error('Device is lost');")
        await p.open('?mode=cpu'); await p.pick(p.files('party', 8)); await p.done(); i = await p.info()
        check('all photos checked', i['ok'] == 8 and i['bad'] == 0, i['log'][-5:])
        check('no photo counted twice', i['dup'] == 0)


async def t_memory(b):
    print('no memory for more than one scanner')
    async with Phone(b, service_workers='block') as p:
        # with more than one side by side, every scanner runs out at its second photo
        await patched(p, PHOTO, "self.__k = 0;\n@\n  if (sideBySide && ++self.__k > 1) throw new RangeError('Out of memory');")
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


def nobody(n):
    """Photos without anybody in them: everyone gets them, so everyone has more photos."""
    from PIL import Image
    import io
    out = []
    for i in range(n):
        f = io.BytesIO(); Image.linear_gradient('L').resize((1200, 900)).rotate(90 * i, expand=True).convert('RGB').save(f, 'JPEG', quality=80 + i)
        out.append({'name': f'IMG_9{i:03d}.jpg', 'mimeType': 'image/jpeg', 'buffer': f.getvalue()})
    return out

def loaded(paths): return [{'name': os.path.basename(f), 'mimeType': 'image/jpeg', 'buffer': open(f, 'rb').read()} for f in paths]


async def t_changed(b):
    print('the phone changes the photos after they were chosen (Android 13 and newer make them again; Chrome then refuses to read them)')
    if BROWSER == 'webkit': print(NO_DISK); return # (and an iPhone hands over copies that nobody changes)
    import tempfile, shutil
    async def night(ua, when, slow=True, n=7, disk=False):
        with tempfile.TemporaryDirectory() as d:
            files = [shutil.copy(f, os.path.join(d, f'{i}.jpg')) for i, f in enumerate(p0.files('meetup')[:n])]
            async with Phone(b, user_agent=ua, service_workers='block') as p:
                if slow: await patched(p, 'async function decode(file) {', "async function decode(file) {\n  await new Promise((r) => setTimeout(r, 700));")
                if disk: await patched(p, 'async function put(name, bytes, at = 0) {', "async function put(name, bytes, at = 0) {\n  if (name[0] === 'p') await wait(600);", 'keep')
                await p.open('?mode=cpu&lanes=1'); await p.pick(files)
                await p.pg.wait_for_timeout(when)
                for f in files: os.utime(f, (time.time() + 60, time.time() + 60))
                await p.done(); i = await p.info()
                for f in files: os.utime(f, (time.time() + 120, time.time() + 120))
                await p.pg.locator('#people-list .pill').first.click(); await p.pg.wait_for_timeout(500)
                read = await p.js("async () => { let n = 0; for (const x of window.__ab3ath.S.photos) { try { await x.shareFile.arrayBuffer(); n++; } catch (_) { /* gone */ } } return n; }")
                return i, read, p.errs
    p0 = Phone(b)
    i, read, errs = await night(ANDROID % ('', ''), 1200); check('in the middle of a scan: none is lost', i['ok'] == 7 and i['bad'] == 0 and i['dup'] == 0 and not errs, [i['ok'], i['bad'], errs, i['log'][-4:] if i['bad'] else ''])
    check('and all of them can be sent', read == 7, read)
    i, read, errs = await night(ANDROID % ('', ''), 1200, slow=False, disk=True); check('a slow disk: read in time all the same', i['ok'] == 7 and i['bad'] == 0 and read == 7 and not errs, [i['ok'], i['bad'], read, errs, [l for l in i['log'] if 'cop' in l]])
    # almost at once, with large photos: whoever opens them first and holds on to them wins (24 names for one file of 12 MB)
    with tempfile.TemporaryDirectory() as d:
        one, files = os.path.join(d, 'one'), [os.path.join(d, f'{i}.jpg') for i in range(24)]; data = open(p0.files('meetup')[0], 'rb').read()
        open(one, 'wb').write(data + bytes(12582912 - len(data)))
        for f in files: os.link(one, f)
        async with Phone(b, user_agent=ANDROID % ('', ''), service_workers='block') as p:
            await p.open('?mode=cpu&lanes=1'); await p.pg.wait_for_function("window.__ab3ath.S.engine.state === 'ready'"); await p.pg.set_input_files('#picker', files); await p.pg.wait_for_timeout(200)
            os.utime(one, (time.time() + 60, time.time() + 60)); await p.pg.wait_for_function("window.__ab3ath.S.photos.every((x) => x.settled)", timeout=30000)
            n = await p.js("() => window.__ab3ath.S.photos.filter((x) => x.ours).length"); check('24 large ones, changed after 0.2 s: a copy of every one', n == 24, n)
    # a whole night, on a phone whose disk needs a while: 100 of 4 MB, all of them held open from the beginning
    with tempfile.TemporaryDirectory() as d:
        one, files = os.path.join(d, 'one'), [os.path.join(d, f'{i}.jpg') for i in range(100)]; open(one, 'wb').write(data + bytes(4194304 - len(data)))
        for f in files: os.link(one, f)
        async with Phone(b, user_agent=ANDROID % ('', ''), service_workers='block') as p:
            await patched(p, 'async function drink(m) {', "async function drink(m) {\n  await wait(150);", 'keep')
            await p.open('?mode=cpu&lanes=1'); await p.pg.wait_for_function("window.__ab3ath.S.engine.state === 'ready'"); await p.pg.set_input_files('#picker', files); await p.pg.wait_for_timeout(1000)
            os.utime(one, (time.time() + 60, time.time() + 60)); await p.pg.wait_for_function("window.__ab3ath.S.photos.every((x) => x.settled)", timeout=60000)
            n = await p.js("() => window.__ab3ath.S.photos.filter((x) => x.ours).length"); check('100, changed after a second: a copy of every one', n == 100, n)
    # the scanner is refused at first, before the copy is on disk: it waits for that one and tries again
    async with Phone(b, user_agent=ANDROID % ('', ''), service_workers='block') as p:
        await patched(p, 'async function decode(file) {', "const once = new Set();\nasync function decode(file) {\n  if (!once.has(file.size)) { once.add(file.size); throw new Error('The source image could not be decoded.'); }")
        await p.open('?mode=cpu&lanes=1'); await p.pick(p.files('meetup')); await p.done(); i = await p.info(); check('refused at first: waits for its own copy', i['ok'] == 7 and i['bad'] == 0 and i['dup'] == 0, [i['ok'], i['bad'], i['log'][-4:]])
    # really unreadable: said, and nothing hangs
    async with Phone(b, user_agent=ANDROID % ('', ''), service_workers='block') as p:
        await p.open('?mode=cpu&lanes=1'); await p.pick(loaded(p.files('meetup')) + [{'name': 'x.jpg', 'mimeType': 'image/jpeg', 'buffer': b'not a photo' * 99}]); await p.done(); i = await p.info()
        check('a broken photo is still a broken photo', i['ok'] == 7 and i['bad'] == 1, [i['ok'], i['bad']])
    async with Phone(b, user_agent=ANDROID % ('', ''), service_workers='block') as p: # no disk for the copies
        await patched(p, "  await disk();", "  throw new Error('no disk');", 'keep')
        await p.open('?mode=cpu&lanes=1'); await p.pick(loaded(p.files('meetup')) + [{'name': 'x.jpg', 'mimeType': 'image/jpeg', 'buffer': b'not a photo' * 99}]); await p.done(); i = await p.info()
        check('no disk for copies: as before', i['ok'] == 7 and i['bad'] == 1 and any('not kept: no disk' in l for l in i['log']), [i['ok'], i['bad'], [l for l in i['log'] if 'kept' in l]])


async def t_bigphotos(b):
    print('photos too big to go together (Chrome takes 50 MB at once)')
    import tempfile
    row = "() => { const r = document.querySelector('#people-list .row'); return [r.querySelector('.meta').textContent, r.querySelector('.pill').textContent, document.getElementById('toast').textContent, document.getElementById('toast').classList.contains('show')]; }"
    lab = "() => document.querySelector('#ps-send span').textContent"
    with tempfile.TemporaryDirectory() as d:
        def grown(paths, mb):
            out = []
            for i, f in enumerate(paths):
                q = os.path.join(d, f'{mb}-{i}.jpg'); data = open(f, 'rb').read(); n = (mb if isinstance(mb, int) else mb[i]) * 1048576
                open(q, 'wb').write(data + bytes(max(0, n - len(data)))); out.append(q) # (what follows the picture is ignored)
            return out
        async with Phone(b, user_agent=ANDROID % ('', ''), service_workers='block') as p:
            await p.open('?mode=cpu'); await p.pick(grown(p.files('meetup'), 12)); await p.done(); words = []
            total = int((await p.js(row))[0]); check('somebody has seven of 12 MB', total == 7, total)
            await p.pg.locator('#people-list .avatar').first.click(); await p.pg.wait_for_timeout(700); words.append(await p.js(lab))
            await p.pg.locator('#ps-send').click(); await p.pg.wait_for_timeout(500); r = await p.js(row); words.append(await p.js(lab))
            check('four go first', r == ['3 left', 'Send', '4 sent. Tap Send for the next 3.', True], r)
            await p.pg.locator('#ps-send').click(); await p.pg.wait_for_timeout(500); words.append(await p.js(lab)); a = await p.js('() => window.__shared || []')
            check('then the rest, nothing twice', [len(x) for x in a] == [4, 3] and len(set(sum(a, []))) == 7 and not await p.js('() => window.__refused'), a)
            check('the button says what the next tap does', words == ['Send the first 4 of 7', 'Send the other 3', 'Sent. Send 7 again'], words); check('no errors', not p.errs, p.errs)
        async with Phone(b, user_agent=ANDROID % ('', ''), service_workers='block') as p:
            await p.open('?mode=cpu'); await p.pick(grown(p.files('meetup'), [52, 1, 1, 1, 1, 1, 1])); await p.done()
            for _ in range(2): await p.pg.locator('#people-list .pill').first.click(); await p.pg.wait_for_timeout(500)
            r = await p.js(row); a = await p.js('() => (window.__shared || []).map(x => x.length)')
            check('one that never fits does not hold up the others', a == [6] and r == ['1 left', 'Send', 'This photo is too big for this browser to send.', True], [a, r])
        async with Phone(b, user_agent=IPHONE % ('18_7', '27.2'), service_workers='block') as p:
            await p.open('?mode=cpu'); await p.pick(grown(p.files('meetup'), 12)); await p.done(); await p.pg.locator('#people-list .pill').first.click(); await p.pg.wait_for_timeout(500)
            a = await p.js('() => (window.__shared || []).map(x => x.length)'); check('an iPhone has no such limit', a == [7], a)
    async with Phone(b, user_agent=ANDROID % ('', ''), service_workers='block') as p: # seen on Android 14: "Failed to receive blob"
        await p.pg.add_init_script("""const real = navigator.share; let n = 0; navigator.share = async (d) => { if (!n++) throw new DOMException('Share failed', 'AbortError'); return real(d); };""")
        await p.open('?mode=cpu'); await p.pick(p.files('meetup')); await p.done()
        await p.pg.locator('#people-list .pill').first.click(); await p.pg.wait_for_timeout(500); r = await p.js(row)
        check('Chrome stumbles: ab3ath says so', r[1:] == ['Send', 'Your browser could not pass the photos on. Tap Send again.', True], r)
        await p.pg.locator('#people-list .pill').first.click(); await p.pg.wait_for_timeout(500); r = await p.js(row); check('and the next tap sends', r[1] == 'Sent', r)


async def t_manyphotos(b):
    print('more photos for one person than the browser hands over at once')
    row = "() => { const r = document.querySelector('#people-list .row'); return [r.querySelector('.meta').textContent, r.querySelector('.pill').textContent, document.getElementById('toast').textContent, document.getElementById('toast').classList.contains('show')]; }"
    sent = '() => (window.__shared || []).map(x => x.length)'
    async with Phone(b, user_agent=ANDROID % ('', ''), service_workers='block') as p:
        await p.open('?mode=cpu'); await p.pick(loaded(p.files('meetup')) + nobody(8)); await p.done()
        check('nothing to choose in Settings', await p.js("() => document.getElementById('st-batch').closest('label').hidden"))
        total = int((await p.js(row))[0]); check('somebody has more than ten', total == 15, total)
        await p.pg.locator('#people-list .avatar').first.click(); await p.pg.wait_for_timeout(700)
        lab = "() => document.querySelector('#ps-send span').textContent"
        words = [await p.js(lab)]
        # WhatsApp comes to the front while the message is on: it waits for the person
        hide = "(h) => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => h }); document.dispatchEvent(new Event('visibilitychange')); }"
        await p.pg.locator('#ps-send').click(); await p.pg.wait_for_timeout(300); await p.js(hide, True); await p.pg.wait_for_timeout(3500)
        r = await p.js(row); words.append(await p.js(lab)); check('ten go first', await p.js(sent) == [10] and r[:2] == ['5 left', 'Send'], r)
        check('the message waits while WhatsApp is in front', r[2] == '10 sent. Tap Send for the next 5.' and r[3], r)
        await p.js(hide, False); await p.pg.wait_for_timeout(1500); on = (await p.js(row))[3]; await p.pg.wait_for_timeout(2200)
        check('and goes after a look at it', on and not (await p.js(row))[3])
        await p.pg.locator('#ps-send').click(); await p.pg.wait_for_timeout(600); words.append(await p.js(lab))
        a = await p.js('() => window.__shared'); check('then the rest, nothing twice', [len(x) for x in a] == [10, 5] and len(set(a[0] + a[1])) == 15 and not (await p.js(row))[3], [len(x) for x in a])
        check('the button says what the next tap does', words == ['Send the first 10 of 15', 'Send the other 5', 'Sent. Send 15 again'], words)
        await p.pg.locator('#ps-send').click(); await p.pg.wait_for_timeout(500); await p.pg.locator('#ps-send').click(); await p.pg.wait_for_timeout(500)
        a = await p.js('() => window.__shared'); check('sending again starts from the first', [len(x) for x in a] == [10, 5, 10, 5] and a[2] == a[0] and a[3] == a[1], [len(x) for x in a])
        check('never asked for more than ten', not await p.js('() => window.__refused')); check('no errors', not p.errs, p.errs)
        await p.shot('many-card')
    async with Phone(b, user_agent=ANDROID % ('', ''), service_workers='block') as p:
        await p.open('?mode=cpu'); await p.pick(loaded(p.files('meetup')) + nobody(8)); await p.done()
        big = "() => document.querySelector('#send-all span').textContent"; words = []
        await p.pg.locator('#send-all').click(); await p.pg.wait_for_timeout(400)
        for _ in range(3): words.append(await p.js(big)); await p.pg.locator('#send-all').click(); await p.pg.wait_for_timeout(500)
        check('send to everyone: same person until all are sent', words == ['Send to this person · 1 of 6', 'Send 5 more to this person · 1 of 6', 'Send to this person · 2 of 6'] and await p.js(sent) == [10, 5, 10], [words, await p.js(sent)])
        await p.shot('many-all')
    async with Phone(b, user_agent='Mozilla/5.0 (Linux; Mobile) SomeBrowser/1.0', service_workers='block') as p:
        await p.pg.add_init_script("""const real = navigator.share; navigator.share = async (d) => { if (d.files.length > 10) throw new DOMException('Permission denied', 'NotAllowedError'); return real(d); };""")
        await p.open('?mode=cpu'); await p.pick(loaded(p.files('meetup')) + nobody(8)); await p.done()
        await p.pg.locator('#people-list .pill').first.click(); await p.pg.wait_for_timeout(500); r = await p.js(row)
        check('an unknown browser that refuses: ab3ath says so', r[2] == 'This browser takes 10 photos at a time. Tap Send again.', r)
        await p.pg.locator('#people-list .pill').first.click(); await p.pg.wait_for_timeout(500); check('and the next tap works', await p.js(sent) == [10], await p.js(sent))
    async with Phone(b, user_agent=IPHONE % ('18_7', '27.2'), service_workers='block') as p:
        await p.open('?mode=cpu'); await p.pick(loaded(p.files('meetup')) + nobody(8)); await p.done()
        await p.pg.locator('#people-list .pill').first.click(); await p.pg.wait_for_timeout(500)
        check('an iPhone sends all of them at once', await p.js(sent) == [15], await p.js(sent))
    async with Phone(b, user_agent=IPHONE % ('18_7', '27.2'), service_workers='block') as p: # WhatsApp takes 30 from another app
        await p.pg.add_init_script("localStorage.setItem('ab3ath:settings', JSON.stringify({ batch: 0, strict: 2, noFace: true, v: 2 }))") # saved by an older version
        await p.open('?mode=cpu'); await p.pick(loaded(p.files('meetup')) + nobody(33)); await p.done(); words = []
        check('more than 30 for one person', (await p.js(row))[0] == '40', await p.js(row))
        await p.pg.locator('#people-list .avatar').first.click(); await p.pg.wait_for_timeout(700)
        for _ in range(2): words.append(await p.js("() => document.querySelector('#ps-send span').textContent")); await p.pg.locator('#ps-send').click(); await p.pg.wait_for_timeout(600)
        check('an iPhone sends 30, then the rest', await p.js(sent) == [30, 10] and words == ['Send the first 30 of 40', 'Send the other 10'], [await p.js(sent), words])
        check('Settings say 30', await p.js("() => { const s = document.getElementById('st-batch'); return [__ab3ath.S.settings.batch, s.closest('label').hidden, s.options[0].textContent]; }") == [30, False, '30'])


async def t_install(b):
    print('Chrome offers to put the app on the Home Screen')
    play = """() => { const e = new Event('beforeinstallprompt', { cancelable: true }); window.__asked = 0; e.prompt = () => { __asked++; return Promise.resolve(); }; e.userChoice = Promise.resolve({ outcome: 'accepted' }); dispatchEvent(e); return e.defaultPrevented; }"""
    tip = "() => !document.getElementById('install-tip').hidden"
    async with Phone(b, user_agent=ANDROID % ('', ''), service_workers='block') as p:
        await p.open('?mode=cpu'); check('no tip before', not await p.js(tip))
        check('its own bar stays away', await p.js(play)); check('the tip asks instead', await p.js(tip))
        await p.shot('install'); await p.pg.locator('#install-how .link').click(); await p.pg.wait_for_timeout(500)
        check('one tap', await p.js('() => __asked') == 1 and not await p.js(tip)); check('no errors', not p.errs, p.errs)
        await p.js(play); await p.pg.locator('#install-tip-x').click(); await p.pg.wait_for_timeout(500); check('closed', not await p.js(tip))
        await p.js(play); check('and never again', not await p.js(tip))
    async with Phone(b, user_agent='Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36', service_workers='block') as p:
        await p.open('?mode=cpu'); check('computers: left alone', not await p.js(play) and not await p.js(tip))


ROWS = """() => [...document.querySelectorAll('.rows [data-anchor]')].map((li) => [li.dataset.anchor, li.querySelector('.row-name').textContent, li.querySelector('.meta').textContent, li.querySelector('.pill').textContent])"""
SIZES = """() => window.__ab3ath.S.photos.map((x) => [x.id, x.file.name, x.file.type, x.file.size, x.shareFile && x.shareFile.name])"""
BACK = "window.__ab3ath && window.__ab3ath.S.screen === 'results' && !window.__ab3ath.S.scan.running"
DIES = "() => { Storage.prototype.setItem = () => {}; }" # the last thing the page wrote stays, as if the phone had closed it without a word
CARD = "() => { const k = document.getElementById('kept'); return !k.hidden && document.getElementById('kept-text').textContent; }"
NO_DISK = '        skipped: this WebKit has no disk for pages. Real ones are tested on Macs (lab/ios.sh)'


async def t_kept(b):
    print('the phone closed the page while the person was in WhatsApp')
    if BROWSER == 'webkit': print(NO_DISK); return
    async with Phone(b, service_workers='block') as p:
        await p.open('?mode=cpu'); await p.pick(p.files('meetup')); await p.done()
        await p.pg.locator('#people-list .row-name').nth(0).click(); await p.pg.wait_for_timeout(300); await p.pg.keyboard.type('Sara'); await p.pg.keyboard.press('Enter'); await p.pg.wait_for_timeout(800)
        await p.pg.locator('#people-list .pill').nth(1).click(); await p.pg.wait_for_timeout(400)
        await p.pg.locator('#people-list .avatar').nth(2).click(); await p.pg.wait_for_timeout(600); await p.pg.locator('#ps-grid > *').nth(0).click(); await p.pg.wait_for_timeout(300)
        await p.pg.locator('#people-list .avatar').nth(5).click(); await p.pg.wait_for_timeout(600); await p.pg.locator('#ps-hide').click(); await p.pg.wait_for_timeout(900)
        rows, sizes = await p.js(ROWS), await p.js(SIZES)
        check('before', rows[0][1] == 'Sara' and rows[1][3] == 'Sent' and len(rows) >= 5, rows)
        t = time.time(); await p.pg.reload(); await p.pg.wait_for_function(BACK, timeout=15000); s = time.time() - t; await p.pg.wait_for_timeout(500)
        after, again = await p.js(ROWS), await p.js(SIZES); await p.shot('kept')
        check('everything is as it was: names, what was sent, left out and hidden', after == rows, after)
        check('the same photos', again == sizes, again[:2]); check('at once', s < 3, f'{s:.1f} s')
        e = await p.js('() => [window.__ab3ath.S.engine.state, window.__ab3ath.S.engine.crew.length]'); check('no scanner loaded for nothing', e == ['resting', 0], e)
        await p.pg.locator('#people-list .pill').nth(0).click(); await p.pg.wait_for_timeout(500); sent = await p.js('() => window.__shared')
        check('sending goes on', sent and len(sent[0]) == int(rows[0][2]), sent)
        await p.pick(p.files('party', 6), '#add-more'); await p.done(); i = await p.info(); check('more photos', i['ok'] == 13 and not i['dup'], i['title'])
        rows = await p.js(ROWS); await p.pg.wait_for_timeout(900); await p.open('?mode=cpu'); await p.pg.wait_for_function(BACK, timeout=15000); after = await p.js(ROWS); check('are kept as well', after == rows, [len(rows), len(after)])
        # to another page and back
        await p.pg.goto(URL + 'privacy.html'); await p.pg.go_back(); await p.pg.wait_for_function(BACK, timeout=15000); check('back from the privacy page', (await p.info())['ok'] == 13)
        p.pg.on('dialog', lambda d: asyncio.ensure_future(d.accept())); await p.pg.locator('#start-over').click(); await p.pg.wait_for_timeout(1500)
        f = await p.js(FOLDERS); check('start over: nothing stays', f == {} and await p.js("() => window.__ab3ath.S.screen") == 'home', f)
        await p.pg.reload(); await p.ready(); await p.pg.wait_for_timeout(700); check('and nothing comes back', (await p.info())['screen'] == 'home' and not await p.js(CARD)); check('no errors', not p.errs, p.errs)


async def t_keptscan(b):
    print('the phone closed the page in the middle of a scan')
    if BROWSER == 'webkit': print(NO_DISK); return
    slow = "@\n  await new Promise((r) => setTimeout(r, 400));"
    async with Phone(b, service_workers='block') as p:
        await p.open('?mode=cpu&lanes=2'); await p.pick(p.files('party', 12)); await p.done(); whole = await p.js(ROWS)
    async with Phone(b, service_workers='block') as p:
        await patched(p, PHOTO, slow)
        await p.open('?mode=cpu&lanes=2'); await p.pick(p.files('party', 12)); await p.pg.wait_for_function('window.__ab3ath.S.scan.done >= 5', timeout=60000)
        done = await p.js('() => window.__ab3ath.S.scan.done'); await p.js(DIES); await p.pg.reload()
        await p.pg.wait_for_function("window.__ab3ath && window.__ab3ath.S.screen === 'scan'", timeout=15000); await p.pg.wait_for_timeout(300)
        first = await p.js("() => [window.__ab3ath.S.scan.startIndex, document.querySelectorAll('#scan-grid .t').length, document.querySelectorAll('#scan-grid img').length]"); await p.shot('keptscan')
        check('goes on by itself where it was', done - 1 <= first[0] <= 11 and first[1] == 12 and first[2] >= first[0], [done, first])
        i = await p.info(); check('says so', 'goes on in a lighter mode' in i['toast'], i['toast']); check('with half the scanners', i['way'] == 'cpu x1' or '?mode' in p.pg.url, i['way'])
        await p.done(); i = await p.info(); rows = await p.js(ROWS)
        check('finds the same people', i['ok'] == 12 and not i['bad'] and not i['dup'] and [r[2] for r in rows] == [r[2] for r in whole], [r[2] for r in rows]); check('no errors', not p.errs, p.errs)
    async with Phone(b, service_workers='block') as p: # again and again
        await patched(p, PHOTO, slow)
        await p.open('?mode=cpu&lanes=1'); await p.pick(p.files('party', 12)); seen = []
        for _ in range(4):
            await p.pg.wait_for_function("window.__ab3ath.S.scan.running && window.__ab3ath.S.engine.state === 'ready'", timeout=60000); await p.pg.wait_for_timeout(700); await p.js(DIES); await p.pg.reload(); await p.pg.wait_for_function('window.__ab3ath && true'); await p.pg.wait_for_timeout(1500); seen.append((await p.info())['screen'])
        check('not for ever', seen == ['scan', 'scan', 'scan', 'home'], seen); c = await p.js(CARD); check('then the person decides', c == 'Your phone closed the page to save memory. Your 12 photos are still here.', c); await p.shot('keptcard')
        await p.pg.locator('#go-on').click(); await p.done(); i = await p.info(); check('and it goes on', i['ok'] == 12 and not i['dup'], i['title'])
    async with Phone(b, service_workers='block') as p: # it comes back with another face model
        await p.open('?mode=cpu'); await p.pick(p.files('meetup', 5)); await p.pg.wait_for_function('window.__ab3ath.S.scan.done >= 2', timeout=60000); await p.js(DIES)
        await p.open('?mode=cpu&face=r50', ready=False); await p.done(); i = await p.info(); n = await p.js("() => [...new Set(window.__ab3ath.S.instances.filter(x => x.face).map(x => x.face.desc.length))].length")
        check('another face model: everything is read again', i['ok'] == 5 and not i['dup'] and i['stats']['model'] == 'r50' and n == 1, [i['title'], i['stats']['model'], n])


async def t_kepttab(b):
    print('the browser was closed: the first screen offers the photos')
    if BROWSER == 'webkit': print(NO_DISK); return
    async def tab(p, old=True, hours=2):
        if old: await p.pg.close()
        await p.new_page(); await p.pg.goto(URL + 'privacy.html'); await p.js("(ms) => { const k = 'ab3ath:kept', at = +localStorage.getItem(k); if (at > 1) localStorage.setItem(k, at - ms); }", hours * 36e5)
        await p.open('?mode=cpu'); await p.pg.wait_for_timeout(900); return await p.js(CARD)
    async with Phone(b, service_workers='block') as p:
        await p.open('?mode=cpu'); await p.pick(p.files('meetup')); await p.done(); rows = await p.js(ROWS); await p.pg.wait_for_timeout(900); one = p.pg
        c = await tab(p, old=False); check('not while the other tab is open', c is False, c); await p.pick(p.files('party', 4)); await p.done(); await p.pg.wait_for_timeout(900)
        f = await p.js(FOLDERS); check('two tabs, two nights', len(f) == 2, f); await one.close()
        c = await tab(p); check('two hours later: the newest is offered', c == 'Your 4 photos are still here.', c); f = await p.js(FOLDERS); check('the other one is gone', len(f) == 1, f)
        await p.pg.locator('#go-on').click(); await p.pg.wait_for_function(BACK, timeout=15000); check('one tap', (await p.info())['ok'] == 4)
        await tab(p, hours=0); i = await p.info(); check('soon after: they are on the screen again', i['screen'] == 'results' and i['ok'] == 4 and 'still here' in i['toast'] and await p.js('() => window.__ab3ath.S.engine.state') == 'resting', [i['title'], i['toast']])
        for k in range(await p.pg.locator('.rows .pill').count()): await p.js("(k) => { document.getElementById('others').open = true; document.querySelectorAll('.rows .pill')[k].click(); }", k); await p.pg.wait_for_timeout(500)
        await p.pg.wait_for_timeout(900); c = await tab(p, hours=0); i = await p.info(); check('everybody has their photos: only offered', i['screen'] == 'home' and c == 'Your 4 photos are still here.', [i['screen'], c])
        c = await tab(p); await p.pg.locator('#kept-x').click(); await p.pg.wait_for_timeout(900); f = await p.js(FOLDERS); check('or away with them', c and f == {} and not await p.js(CARD), f); c = await tab(p); check('for good', c is False, c)
        await p.pick(p.files('meetup', 3)); await p.done(); await p.pg.wait_for_timeout(900); c = await tab(p); check('three', c == 'Your 3 photos are still here.', c)
        await p.pick(p.files('party', 5)); await p.done(); await p.pg.wait_for_timeout(1500); f = await p.js(FOLDERS); check('new photos take their place', len(f) == 1 and list(f.values()) == [6], f); check('no errors', not p.errs, p.errs)
        ends = await p.js("async () => (navigator.storageBuckets ? await (await navigator.storageBuckets.open('nights')).expires() - Date.now() : 864e5) / 36e5"); check('Chrome deletes them by itself after a day', 23 < ends < 24.1, ends)
        await patched(p, 'const old = !out.rest', 'const old = true || !out.rest', 'keep'); c = await tab(p); f = await p.js(FOLDERS); check('after a day they are deleted', c is False and f == {}, [c, f])


async def t_keptnot(b):
    print('photos that cannot be kept')
    async def night(p, n=7): await p.open('?mode=cpu'); await p.pick(p.files('meetup', n)); await p.done(); await p.pg.wait_for_timeout(900); return await p.info()
    kept = lambda i: [l for l in i['log'] if 'not kept' in l]
    async with Phone(b, service_workers='block') as p: # private tabs
        await patched(p, "  await disk();", "  throw new Error('no disk');", 'keep')
        i = await night(p); check('no disk: works as always', i['ok'] == 7 and len(i['main']) == 6 and len(kept(i)) == 1, kept(i))
        await p.pg.locator('#people-list .pill').nth(0).click(); await p.pg.wait_for_timeout(500); check('sends', await p.js('() => window.__shared.length') == 1)
        await p.pg.reload(); await p.ready(); i = await p.info(); check('and starts from the beginning after a reload', i['screen'] == 'home' and not p.errs, p.errs)
    if BROWSER == 'webkit': print(NO_DISK); return
    async with Phone(b, service_workers='block') as p:
        await patched(p, "  const entry = await folder.getFileHandle(name, { create: true });", "@\n  if (/^[p]3|c/.test(name)) throw new Error('the disk is full');", 'keep')
        i = await night(p); f = await p.js(FOLDERS); check('the disk is full: goes on without', i['ok'] == 7 and list(f.values()) == [3] and len([l for l in i['log'] if 'No more photos are kept' in l]) == 1, [f, i['log']])
        await p.js("() => { document.querySelector('.rows .pill').click(); }"); await p.pg.wait_for_timeout(900); rows = await p.js(ROWS); await p.pg.reload(); await p.pg.wait_for_function(BACK, timeout=15000); await p.pg.wait_for_timeout(400); i = await p.info(); after = await p.js(ROWS)
        check('and brings back what there is', i['ok'] == 2 and '5 photos were not kept' in i['toast'], i['toast'])
    async with Phone(b, service_workers='block') as p:
        await patched(p, "    if (m.note.rest) Object.assign(m.note.rest, { v: VERSION, at: Date.now() });", "@\n    if (m.note.rest && m.note.rest.sent.length) throw new Error('the disk broke');", 'keep')
        await p.open('?mode=cpu'); await p.pick(originals(p.files('meetup'))); await p.done(); await p.pg.wait_for_function('window.__ab3ath.S.photos.every(x => x.shareFile)', timeout=60000); await p.pg.wait_for_timeout(600)
        await p.js("() => { document.querySelector('.rows .pill').click(); }"); await p.pg.wait_for_timeout(1200); i = await p.info()
        same = await p.js("async () => (await Promise.all(window.__ab3ath.S.photos.map(async (x) => (await createImageBitmap(x.shareFile)).width > 500))).every(Boolean)")
        check('the disk breaks: the copies that are there can still be sent', len(kept(i)) == 1 and same, kept(i)); await p.pg.reload(); await p.ready(); await p.pg.wait_for_timeout(900); f = await p.js(FOLDERS)
        check('and the next visit tidies up', (await p.info())['screen'] == 'home' and f == {} and not await p.js(CARD), f)
    async with Phone(b, service_workers='block') as p:
        await patched(p, "  else if (!folder) return;", "  else if (!folder || m.photo > 5) return;", 'keep')
        await night(p); await p.pg.reload(); await p.pg.wait_for_function(BACK, timeout=15000); await p.pg.wait_for_timeout(400); i = await p.info(); check('closed before all were written: says how many are missing', i['ok'] == 5 and '2 photos were not kept' in i['toast'], i['toast'])
    async with Phone(b, service_workers='block') as p: # in the middle of a note
        await night(p); rows = await p.js(ROWS); old = p.pg; await p.new_page(); await p.pg.goto(URL + 'privacy.html'); await old.close(); await p.pg.wait_for_timeout(500)
        cut = await p.js("""async () => { const root = await (""" + DISK + """); for await (const [n, d] of root.entries()) { const f = await d.getFileHandle('notes'), size = (await f.getFile()).size, w = await f.createWritable({ keepExistingData: true }); await w.truncate(size - 5); await w.close(); return size; } }""")
        await p.open('?mode=cpu'); await p.pg.wait_for_function(BACK, timeout=15000); after = await p.js(ROWS); check('a note that was cut off', cut > 1000 and after == rows, len(after))
        await p.pg.wait_for_timeout(600); await p.pg.reload(); await p.pg.wait_for_function(BACK, timeout=15000); after = await p.js(ROWS); check('and notes after it', after == rows, len(after))
    async with Phone(b, service_workers='block') as p: # iPhone originals: their copies are kept as well
        await p.open('?mode=cpu'); await p.pick(originals(p.files('meetup'))); await p.done(); await p.pg.wait_for_function('window.__ab3ath.S.photos.every(x => x.shareFile)', timeout=60000); await p.pg.wait_for_timeout(500); sh = await p.js(SHARES)
        await p.pg.reload(); await p.pg.wait_for_function(BACK, timeout=15000); after = await p.js(SHARES); made = await p.js("() => window.__ab3ath.reportText().includes('JPEG copies')"); check('JPEG copies are there at once', after == sh and sh[0][1] == 'image/jpeg' and not made, after[:2])
        same = await p.js("async () => (await Promise.all(window.__ab3ath.S.photos.map(async (x) => (await createImageBitmap(x.shareFile)).width > 500))).every(Boolean)"); check('and open', same)


async def t_badphoto(b):
    print('one photo always kills the scanner')
    async with Phone(b, service_workers='block') as p:
        await patched(p, 'async function decode(file) {', "async function decode(file) {\n  if (file.size === __BAD__) return { work: null, w: 1, h: 1, ms: 0 };".replace('__BAD__', str(os.path.getsize(p.files('party')[4]))))
        await p.open('?mode=cpu'); await p.pick(p.files('party', 9)); await p.done(); i = await p.info()
        check('the other photos are fine', i['ok'] == 8 and i['bad'] == 1, f"ok {i['ok']} bad {i['bad']}")
        sub = await p.js("() => document.getElementById('results-sub').textContent"); check('and the person hears about it', sub.startswith('1 photo could not be opened.'), sub)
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


CHIP, COUNT = "  if (chip) { // both in one go", "\n    self.__n = (self.__n || 0) + 1;\n    "
WRONG = "function checkError(data, rows, want) {"
NO_CHIP = '        skipped: no graphics chip here, or another engine (CHANNEL=chromium uses the one of this PC)'


def own(i): return str((i['stats'] or {}).get('runtime')).startswith('own')


async def on_chip(b, name, find, put, photos, script=None, before=None):
    """Our own graphics engine (engine/gpu.js) on a real graphics chip, with a fault built in. Returns the phone's state after a scan, or None without a chip."""
    print(name)
    async with Phone(b, service_workers='block') as p:
        if find: await patched(p, find, put)
        if script: await patched(p, *script)
        if before: await before(p)
        await p.open(); i = await p.info()
        if not own(i) and not any('wrong numbers' in l for l in i['log']): print(NO_CHIP); return None, i
        first = i
        await p.pick(photos); await p.done(); i = await p.info(); i['errs'] = p.errs
        return i, first


AWAY = "let away = false; Object.defineProperty(document, 'hidden', { get: () => away }); window.__away = (v) => { away = v; document.dispatchEvent(new Event('visibilitychange')); };"


async def t_rest(b):
    print('the scanner rests while the person is in another app')
    async with Phone(b, service_workers='block') as p:
        await p.pg.add_init_script(AWAY)
        await p.open()
        await p.js('() => window.__away(true)'); await p.js('() => window.__away(false)'); i = await p.info()
        check('not on the first screen', await p.js('() => window.__ab3ath.S.engine.crew.length') >= 1 and await p.js('() => window.__ab3ath.S.engine.state') == 'ready')
        await p.pick(p.files('meetup')); await p.pg.wait_for_function('window.__ab3ath.S.scan.done >= 2', timeout=60000)
        await p.js('() => window.__away(true)'); n = await p.js('() => window.__ab3ath.S.engine.crew.length'); await p.js('() => window.__away(false)')
        check('not in the middle of a scan', n >= 1); await p.done(); i = await p.info(); check('which goes on', i['ok'] == 7 and i['dup'] == 0, i['ok'])
        await p.js('() => window.__away(true)'); e = await p.js("() => [window.__ab3ath.S.engine.crew.length, window.__ab3ath.S.engine.state]"); await p.js('() => window.__away(false)')
        check('after it: no scanner left in memory', e == [0, 'resting'], e)
        i = await p.info(); check('the results are still there', len(i['main']) == 6 and i['screen'] == 'results', i['main'])
        await p.pg.locator('#people-list .pill').nth(0).click(); await p.pg.wait_for_timeout(700)
        check('and can be sent', len((await p.js('() => (window.__shared || [[]])[0]'))) == 7, await p.js('() => window.__shared'))
        await p.pick(p.files('party', 6), '#add-more'); await p.done(); i = await p.info()
        check('more photos wake it up', i['ok'] == 13 and i['bad'] == 0 and i['dup'] == 0, i['log'][-4:]); check('no errors', not p.errs, p.errs)


ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8%s) AppleWebKit/537.36 (KHTML, like Gecko)%s Chrome/138.0.0.0 Mobile Safari/537.36'
IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS %s like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/%s Mobile/15E148 Safari/604.1'


async def t_cannotsend(b):
    print('a browser that cannot hand photos to other apps')
    kinds = (('inside another app', ANDROID % ('; wv', ' Version/4.0'), 'delete Navigator.prototype.share; delete Navigator.prototype.canShare; navigator.share = navigator.canShare = undefined;', 'Open in your browser', 'intent://localhost/x#', None),
             ('Firefox', 'Mozilla/5.0 (Android 14; Mobile; rv:148.0) Gecko/148.0 Firefox/148.0', 'navigator.canShare = (d) => !(d && d.files);', 'Open in Chrome', None, 'package=com.android.chrome'))
    for name, ua, without, label, _, wants in kinds:
        async with Phone(b, user_agent=ua, service_workers='block') as p:
            await p.pg.add_init_script(without); await p.open('?mode=cpu'); await p.shot('cannotsend-' + name.split()[0])
            check(f'{name}: the button opens a browser that can', await p.pg.locator('#pick').inner_text() == label, await p.pg.locator('#pick-hint').inner_text())
            if BROWSER == 'chromium': # where the tap goes (nothing on a PC opens such a link)
                cdp = await p.ctx.new_cdp_session(p.pg); went = []
                cdp.on('Page.frameRequestedNavigation', lambda e: went.append(e['url'])); await cdp.send('Page.enable')
                await p.pg.locator('#pick').click(); await p.pg.wait_for_timeout(500)
                went += await p.js("() => [...document.querySelectorAll('iframe')].map(f => f.src)") # (in a frame when the app might not know such links)
                check('with a link Android understands', went and went[0].startswith('intent://') and ';scheme=http;' in went[0] and went[0].endswith(';end') and (wants or 'BROWSABLE;end') in went[0], went)
                await p.pg.wait_for_timeout(2600); toast = (await p.info())['toast']; check('and a word when nothing happens', 'Did not open?' in toast, toast)
                check('the page stays', await p.js("() => !!window.__ab3ath && location.href.startsWith('http')"))
            await p.pick(p.files('meetup', 3), '#pick-hint button'); await p.done(); i = await p.info()
            check('choosing anyway works', i['ok'] == 3)
            await p.pg.locator('#people-list .pill').nth(0).click(); await p.pg.wait_for_timeout(300)
            toast = (await p.info())['toast']; check('and Send says where to go', label.replace('Open in ', '') in toast, toast)
            check('no errors', not p.errs, p.errs)
    async with Phone(b, user_agent=ANDROID % ('', ''), service_workers='block') as p:
        await p.open('?mode=cpu', ready=False)
        check('Chrome on Android sees nothing of it', await p.pg.locator('#pick').inner_text() == 'Choose photos' and not await p.pg.locator('#pick-hint').is_visible())


async def t_pickhint(b):
    print('the guide that makes the photo picker of an iPhone faster')
    for ua, wants in ((IPHONE % ('18_7', '27.2'), ['Choose photos below, then tap  at the bottom left', 'Tap Options']), (IPHONE % ('18_6', '18.6'), ['Choose photos below, then tap  at the bottom right']),
                      (IPHONE % ('17_5', '17.5'), ['Choose photos below, then tap Options at the bottom left']), (IPHONE % ('16_6', '16.6'), []), (ANDROID % ('', ''), [])):
        async with Phone(b, user_agent=ua, service_workers='block') as p:
            await p.open('?mode=cpu', ready=False); line = p.pg.locator('#pick-hint'); name = ua.split('(')[1].split(';')[0] + ' ' + ua.split('Version/')[-1][:4]
            if not wants: check(name + ' does not need it', not await line.is_visible()); continue
            await line.locator('button').click(); await p.pg.wait_for_timeout(600)
            text = await p.js("() => [...document.querySelectorAll('#fa-steps li')].map(e => e.textContent)")
            check(name, text == wants + ['Scroll to the last list and tap Current', 'Close it at the top and pick your photos'], text)
            check('everything on the screen', await p.js("() => { const r = document.getElementById('fa-pick').getBoundingClientRect(); return r.top > 0 && r.bottom <= innerHeight; }"))
            async with p.pg.expect_file_chooser(timeout=5000) as fc: await p.pg.locator('#fa-pick').click()
            await fc.value; await p.pg.wait_for_timeout(500); check('its button opens the photos', await p.pg.locator('#sheet-faster').is_hidden())
            if '27.2' not in ua: continue
            await p.ready(); await p.pick(p.files('meetup', 2)); await p.done(); await p.js("() => window.__ab3ath.go('home')"); await p.pg.wait_for_timeout(500)
            check('stays after photos that were converted', await line.is_visible())
            await p.pick(originals(p.files('meetup', 2))); await p.done(); await p.js("() => window.__ab3ath.go('home')"); await p.pg.wait_for_timeout(500)
            check('and goes when somebody has used it', not await line.is_visible())
            await p.open('?mode=cpu', ready=False); check('for good', not await line.is_visible()); check('no errors', not p.errs, p.errs)


async def t_oldwrite(b):
    print('a Chrome that writes only views of bytes to the disk (109 and 113, the ones that came with Android 13 and 14)')
    if BROWSER == 'webkit': print(NO_DISK); return
    async with Phone(b, user_agent=ANDROID % ('', ''), service_workers='block') as p:
        await patched(p, "'use strict';", """'use strict';
const real = FileSystemSyncAccessHandle.prototype.write;
FileSystemSyncAccessHandle.prototype.write = function (x, o) { if (!ArrayBuffer.isView(x)) throw new TypeError("parameter 1 is not of type 'ArrayBufferView'."); return real.call(this, x, o); };""", 'keep')
        await p.open('?mode=cpu&lanes=1'); await p.pick(p.files('meetup')); await p.done(); await p.pg.wait_for_function("window.__ab3ath.S.photos.every((x) => x.settled)", timeout=20000)
        n = await p.js("() => window.__ab3ath.S.photos.filter((x) => x.ours).length"); i = await p.info(); check('a copy of every photo', n == 7 and not p.errs, [n, p.errs, [l for l in i['log'] if 'kept' in l or 'no copy' in l][:2]])


async def t_previews(b):
    print('the small pictures that cameras put into photos are on the screen before the scan')
    import tempfile, preview
    for ua in (None, ANDROID % ('', ''), (ANDROID % ('', '')).replace('Android 14', 'Android 11')): # on Android the beginnings come from the copier
      with tempfile.TemporaryDirectory() as d:
        if ua and BROWSER == 'webkit': continue
        async with Phone(b, service_workers='block', **({'user_agent': ua} if ua else {})) as p:
            files = []; src = p.files('meetup') + p.files('party', 15)
            for i, f in enumerate(src): # every third is held upright (6), one has none, one is cut off inside its notes
                data = open(f, 'rb').read(); data = data if i == 1 else preview.add(data, 6 if i % 3 == 0 else 1); files.append(os.path.join(d, f'{i:02}.jpg')); open(files[-1], 'wb').write(data)
            bad = os.path.join(d, 'z.jpg'); open(bad, 'wb').write(preview.add(open(src[2], 'rb').read())[:3000]); files.append(bad)
            await patched(p, 'async function decode(file) {', "async function decode(file) {\n  self.slow = (self.slow || 0) + 1; if (self.slow < 7) await new Promise((r) => setTimeout(r, 900));")
            await p.open('?mode=cpu&lanes=1'); await p.pg.wait_for_function("window.__ab3ath.S.engine.state === 'ready'"); await p.pg.set_input_files('#picker', files); t = time.time()
            await p.pg.wait_for_function("document.querySelectorAll('#scan-grid .pending :is(img, canvas)').length >= 20", timeout=5000); took = round(time.time() - t, 2)
            await p.pg.wait_for_timeout(300); tiles = await p.js("() => [...document.querySelectorAll('#scan-grid .t')].map((t) => { const i = t.querySelector('img, canvas'); return i ? [(i.naturalWidth || i.width) > 0, i.style.transform, getComputedStyle(i).opacity] : null; })")
            check('there while nothing is scanned yet', took < 1, took); check('the one without gets one as well, the broken one does not', bool(tiles[1]) and tiles[-1] is None and sum(t is not None for t in tiles) == len(src), [tiles[1], tiles[-1]])
            check('turned like the photo, and pale', tiles[3][1] == 'rotate(90deg)' and tiles[2][1] == 'rotate(0deg)' and tiles[4][2] == '0.45' and all(t[0] for t in tiles if t), [tiles[3], tiles[2], tiles[4]])
            await p.pg.screenshot(path=os.path.join(os.environ.get('SLOWSHOT') or d, 'previews.png'))
            await p.pg.wait_for_function("window.__ab3ath.S.scan.done >= 5", timeout=30000); await p.pg.wait_for_timeout(300)
            t5 = await p.js("() => [...document.querySelectorAll('#scan-grid .t:not(.pending)')].map((t) => { const i = t.querySelectorAll('img'); return [i.length, i[0].src === [...window.__ab3ath.S.photos].filter((x) => x.thumbUrl).map((x) => x.thumbUrl).find((u) => u === i[0].src), getComputedStyle(i[0]).opacity]; })")
            check('scanned: its own picture, once, bright', len(t5) >= 5 and all(x[0] == 1 and x[1] and x[2] == '1' for x in t5), t5[:3])
            await p.pg.screenshot(path=os.path.join(os.environ.get('SLOWSHOT') or d, 'previews2.png'))
            await p.done(); i = await p.info(); check('the scan is as always', i['ok'] == len(src) and i['bad'] == 1 and not p.errs, [i['ok'], i['bad'], p.errs])


async def t_looks(b):
    print('photos without a small picture of their own are seen before the scanner is ready')
    import tempfile, io
    from PIL import Image, ImageDraw
    def photo(w, h, turned=0, kind='JPEG'): # red at the upper left once it is upright
        im = Image.new('RGB', (w, h), (30, 60, 200)); ImageDraw.Draw(im).rectangle([0, 0, w // 2, h // 2], fill=(220, 30, 30)); ex = Image.Exif()
        if turned: im = im.rotate({6: 90, 3: 180, 8: -90}[turned], expand=True); ex[0x112] = turned
        out = io.BytesIO(); im.save(out, kind, **({'exif': ex.tobytes(), 'quality': 90} if turned else {})); return out.getvalue()
    made = {'a.jpg': photo(4000, 3000), 'b.jpg': photo(3000, 4000), 'c.jpg': photo(3000, 4000, 6), 'd.jpg': photo(4000, 3000, 3), 'e.jpg': photo(3000, 4000, 8), 'f.png': photo(1170, 2532, 0, 'PNG'), 'g.jpg': photo(640, 480), 'h.jpg': photo(1600, 1200)}
    with tempfile.TemporaryDirectory() as d:
        for n, data in {**made, 'z.jpg': made['a.jpg'][:300]}.items(): open(os.path.join(d, n), 'wb').write(data)
        files = [os.path.join(d, n) for n in sorted(os.listdir(d))]
        for ua in (None, ANDROID % ('', '')):
            if ua and BROWSER == 'webkit': continue
            async with Phone(b, service_workers='block', **({'user_agent': ua} if ua else {})) as p:
                go = asyncio.Event()
                async def late(r): await go.wait(); await r.continue_()
                await p.ctx.route('**/models/*', late); await p.open('?mode=cpu&lanes=1', ready=False); await p.pg.set_input_files('#picker', files + p.files('meetup')); t = time.time()
                await p.pg.wait_for_function("document.querySelectorAll('#scan-grid .pending :is(img, canvas)').length >= 15", timeout=15000); took = round(time.time() - t, 1); await p.pg.wait_for_timeout(500)
                seen = await p.js("""() => [...document.querySelectorAll('#scan-grid .t')].map((t) => { const i = t.querySelector('img, canvas'); if (!i) return null; const c = document.createElement('canvas'), k = c.getContext('2d'); c.width = (i.naturalWidth || i.width); c.height = (i.naturalHeight || i.height); k.drawImage(i, 0, 0);
                    const red = (x, y) => { const v = k.getImageData(c.width * x | 0, c.height * y | 0, 1, 1).data; return v[0] > v[2] ? 1 : 0; }; return [c.width > c.height, [red(.2, .2), red(.8, .2), red(.2, .8), red(.8, .8)].join(''), Math.max(c.width, c.height)]; })""")
                check('all of them, while nothing can be scanned', took < 12 and all(seen[:8]) and all(seen[9:]) and await p.js("() => window.__ab3ath.S.scan.done") == 0, [took, sum(x is not None for x in seen)])
                check('upright, whatever the camera did', all(x[1] == '1000' for x in seen[:8]), seen[:8])
                check('small, and nothing for the broken one', all(x[2] <= 700 for x in seen if x) and seen[8] is None, [max(x[2] for x in seen if x), seen[8]])
                go.set(); await p.pg.wait_for_function("window.__ab3ath.S.screen === 'results' && !window.__ab3ath.S.scan.running", timeout=120000); i = await p.info(); check('the scan is as always', i['ok'] == 15 and i['bad'] == 1 and not p.errs, [i['ok'], i['bad'], p.errs])
        many = []
        for k in range(200): many.append(os.path.join(d, f'n{k:02}.jpg')); open(many[-1], 'wb').write(made['a.jpg'])
        async with Phone(b, service_workers='block') as p:
            await patched(p, 'async function decode(file) {', "async function decode(file) {\n  self.slow = (self.slow || 0) + 1; if (self.slow > 2) await new Promise((r) => setTimeout(r, 6000));")
            await p.open('?mode=cpu&lanes=1'); await p.pg.wait_for_function("window.__ab3ath.S.engine.state === 'ready'"); await p.pg.set_input_files('#picker', many)
            await p.pg.wait_for_function("window.__ab3ath.S.scan.done >= 1", timeout=30000); await p.js("() => { window.__ab3ath.S.engine.state = 'loading'; }"); await p.pg.wait_for_timeout(5000)
            n = await p.js("() => { const has = (t) => !!t.querySelector('img, canvas'), see = (t) => t.getBoundingClientRect().top < innerHeight, near = (t) => t.getBoundingClientRect().top < 2 * innerHeight + 5, all = [...document.querySelectorAll('#scan-grid .pending')].slice(8); return [all.filter(see).length, all.filter((t) => see(t) && has(t)).length, all.filter((t) => !near(t)).length, all.filter((t) => !near(t) && has(t)).length]; }")
            check('a scanner that starts again in the middle: only the screen and the one below', n[0] > 5 and n[1] >= n[0] - 8 and n[2] > 20 and n[3] == 0, n)
            await p.js("() => document.querySelectorAll('#scan-grid .t')[190].scrollIntoView()"); t = time.time()
            try: await p.pg.wait_for_function("document.querySelectorAll('#scan-grid .t')[190].querySelector('img, canvas')", timeout=20000); came = True
            except Exception: came = False
            check('and what comes on the screen later', came, round(time.time() - t, 1))
        async with Phone(b, service_workers='block') as p: # the page never gets its photo open: the scanners go on
            await p.open('?mode=cpu&lanes=2'); await p.pg.wait_for_function("window.__ab3ath.S.engine.state === 'ready'")
            await p.js("() => { window.asked = 0; const never = () => { window.asked++; return new Promise(() => {}); }; window.createImageBitmap = never; if (window.ImageDecoder) window.ImageDecoder = function () { this.decode = never; this.close = () => {}; }; }")
            await p.pg.set_input_files('#picker', many[:20] + files[2:3]); await p.pg.wait_for_function("window.__ab3ath.S.screen === 'results' && !window.__ab3ath.S.scan.running", timeout=90000); i = await p.info()
            check('a look that never ends does not stop the scan', i['ok'] == 21 and await p.js("() => window.asked") == 1 and not p.errs, [i['ok'], await p.js("() => window.asked"), p.errs])


async def t_inturn(b):
    print('Android 12 and older: the photos are read in turn, not all opened at once')
    if BROWSER == 'webkit': print(NO_DISK); return
    import tempfile
    p0 = Phone(b); data = open(p0.files('meetup')[0], 'rb').read()
    with tempfile.TemporaryDirectory() as d:
        one, files = os.path.join(d, 'one'), [os.path.join(d, f'{i:03}.jpg') for i in range(100)]; open(one, 'wb').write(data + bytes(4194304 - len(data)))
        for f in files: os.link(one, f)
        for name, few in (('Android 11', True), ('Android 14', False)):
            async with Phone(b, user_agent=(ANDROID % ('', '')).replace('Android 14', name), service_workers='block') as p:
                await patched(p, 'function hold(m) {', "function hold(m) {\n  self.most = Math.max(self.most || 0, later.filter((x) => x.from && !x.early).length + reading + 1); caches.open('most').then((c) => c.put('/most', new Response(self.most)));", 'keep')
                await p.open('?mode=cpu&lanes=1'); await p.pg.wait_for_function("window.__ab3ath.S.engine.state === 'ready'"); await p.pg.set_input_files('#picker', files)
                await p.pg.wait_for_function("window.__ab3ath.S.photos.length === 100 && window.__ab3ath.S.photos.every((x) => x.settled)", timeout=60000)
                n, most, heads = await p.js("async () => { const all = window.__ab3ath.S.photos; return [all.filter((x) => x.ours).length, +await (await (await caches.open('most')).match('/most')).text(), all.filter((x) => x.plain !== undefined).length]; }")
                check(f'{name}: a copy of every one, {"a few" if few else "all"} open at once', n == 100 and heads == 100 and (most <= 4 if few else most > 50) and not p.errs, [n, most, heads, p.errs])


async def t_screenfirst(b):
    print('a slow scanner: what is on the screen is seen at once, and an older Android copies after that')
    import tempfile
    night = (Phone(b).files('meetup') + Phone(b).files('party', 15)) * 3
    for name in ((None,) if BROWSER == 'webkit' else ('Android 11', 'Android 14')):
        async with Phone(b, service_workers='block', **({'user_agent': (ANDROID % ('', '')).replace('Android 14', name)} if name else {})) as p:
            await patched(p, 'async function decode(file) {', "async function decode(file) {\n  await new Promise((r) => setTimeout(r, 6000));")
            await p.open('?mode=cpu&lanes=1'); await p.pg.wait_for_function("window.__ab3ath.S.engine.state === 'ready'")
            await p.pg.set_input_files('#picker', night); t = time.time()
            try: await p.pg.wait_for_function("(() => { const on = window.__ab3ath.S.photos.filter((x) => x.tile && x.tile.inSight && x.scan !== 'busy'); return on.length > 5 && on.every((x) => x.tile.firstChild); })()", timeout=15000); ok = True
            except Exception: ok = False
            took = round(time.time() - t, 1); done = await p.js("() => window.__ab3ath.S.scan.done"); check(f'{name or "iPhone"}: the screen is full before the second photo is scanned', ok and done <= 1, [took, done])
            await p.pg.wait_for_timeout(2500); below = await p.js("() => { const h = innerHeight, t = [...document.querySelectorAll('#scan-grid .t')].filter((x) => { const y = x.getBoundingClientRect().top; return y > h && y < 1.9 * h; }); return [t.length, t.filter((x) => x.firstChild).length, window.__ab3ath.S.scan.done]; }")
            check('and soon the screen below as well', below[0] > 0 and below[0] == below[1] and below[2] <= 1, below)
            if name:
                await p.pg.wait_for_function("window.__ab3ath.S.photos.every((x) => x.settled)", timeout=20000); check('and a copy of every one soon after', await p.js("() => window.__ab3ath.S.photos.every((x) => x.ours)"), round(time.time() - t, 1))
            check('no errors', not p.errs, p.errs)


async def t_slowstart(b):
    print('an older, slow Android: the page does not read all photos at once while the copier is still at it')
    if BROWSER == 'webkit': print(NO_DISK); return
    import tempfile
    p0 = Phone(b); data = open(p0.files('meetup')[0], 'rb').read(); ua = (ANDROID % ('', '')).replace('Android 14', 'Android 11')
    count = """(() => { const slice = File.prototype.slice, read = Blob.prototype.arrayBuffer, some = new WeakSet(); window.reads = 0; window.most = 0; let now = 0;
      Blob.prototype.slice = function (a, b, c) { const it = slice.call(this, a, b, c); if (b === 70000) some.add(it); return it; };
      Blob.prototype.arrayBuffer = async function () { if (!some.has(this)) return read.call(this); window.reads++; window.most = Math.max(window.most, ++now); await new Promise((r) => setTimeout(r, 20)); try { return await read.call(this); } finally { now--; } }; })()"""
    with tempfile.TemporaryDirectory() as d:
        one, files = os.path.join(d, 'one'), [os.path.join(d, f'{i:03}.jpg') for i in range(60)]; open(one, 'wb').write(data)
        for f in files: os.link(one, f)
        for name, how in (('slow', 'await wait(1000);'), ('silent', 'if (later.length) { m.photo && await wait(1); continue; }')):
            async with Phone(b, user_agent=ua, service_workers='block') as p:
                await p.ctx.add_init_script(count); await patched(p, 'async function decode(file) {', "async function decode(file) {\n  await new Promise((r) => setTimeout(r, 6000));")
                async def slowed(r):
                    got = await r.fetch(); text = await got.text(); assert '      m.begun = true;' in text and 'async function put(name, bytes, at = 0) {' in text
                    await r.fulfill(response=got, body=text.replace('      m.begun = true;', '      m.begun = true; ' + how).replace('async function put(name, bytes, at = 0) {', "async function put(name, bytes, at = 0) {\n  if (name[0] === 'p') await wait(700);"))
                await p.ctx.route('**/engine/keep.js*', slowed)
                await p.open('?mode=cpu&lanes=1'); await p.pg.wait_for_function("window.__ab3ath.S.engine.state === 'ready'"); await p.pg.set_input_files('#picker', files)
                await p.pg.wait_for_function("window.__ab3ath.S.photos.length === 60 && window.__ab3ath.S.photos.every((x) => x.plain !== undefined || x.tile.firstChild)", timeout=60000)
                reads, most = await p.js("() => [window.reads, window.most]")
                if name == 'slow': check('a slow one: the page reads none itself', reads == 0 and not p.errs, [reads, most, p.errs])
                else: check('one that says nothing: the page reads them, one after the other', reads > 0 and most == 1 and not p.errs, [reads, most, p.errs])


async def t_oldword(b):
    print('a browser that does not know "from-image" (Chrome before 112, Safari 15): quick pictures all the same, upright')
    from PIL import Image
    import tempfile
    OLD = """(() => { delete window.ImageDecoder; const open = window.createImageBitmap.bind(window); window.old = [0, 0];
      window.createImageBitmap = async (f, how = {}) => { if (how.imageOrientation === 'from-image') { window.old[0]++; throw new TypeError("The provided value 'from-image' is not a valid enum value of type ImageOrientation."); } window.old[1]++; return open(f, { ...how, imageOrientation: 'from-image' }); }; })()"""
    with tempfile.TemporaryDirectory() as d:
        files = []
        for k, turn in enumerate((None, 1, 6, 8, 3)): # red in the corner that is at the top left once it is upright
            im = Image.new('RGB', (900, 1200) if turn in (None, 1, 3) else (1200, 900), 'blue'); w, h = im.size
            im.paste('red', {None: (0, 0, w // 2, h // 2), 1: (0, 0, w // 2, h // 2), 6: (0, h // 2, w // 2, h), 8: (w // 2, 0, w, h // 2), 3: (w // 2, h // 2, w, h)}[turn])
            ex = Image.Exif(); files.append(os.path.join(d, f'o{k}.jpg'))
            if turn: ex[0x112] = turn; im.save(files[-1], exif=ex.tobytes(), quality=92)
            else: im.save(files[-1], quality=92)
        async with Phone(b, service_workers='block') as p:
            go = asyncio.Event()
            async def late(r): await go.wait(); await r.continue_()
            await p.ctx.add_init_script(OLD); await p.ctx.route('**/models/*', late); await p.open('?mode=cpu&lanes=1', ready=False); await p.pg.set_input_files('#picker', files + p.files('meetup'))
            try: await p.pg.wait_for_function("document.querySelectorAll('#scan-grid .pending :is(img, canvas)').length >= 12", timeout=15000)
            except Exception: pass
            await p.pg.wait_for_timeout(500)
            seen = await p.js("""() => [...document.querySelectorAll('#scan-grid .t')].map((t) => { const i = t.querySelector('img, canvas'); if (!i) return null; const c = document.createElement('canvas'), k = c.getContext('2d'); c.width = (i.naturalWidth || i.width); c.height = (i.naturalHeight || i.height); k.drawImage(i, 0, 0);
                const red = (x, y) => { const v = k.getImageData(c.width * x | 0, c.height * y | 0, 1, 1).data; return v[0] > v[2] ? 1 : 0; }; return [c.width, c.height, [red(.2, .2), red(.8, .2), red(.2, .8), red(.8, .8)].join('')]; })""")
            check('every one of them, small', len(seen) == 12 and all(x and x[0] <= 300 for x in seen), [len(seen), sum(x is not None for x in seen), await p.js('() => window.old')])
            check('upright and not squashed', all(x == [300, 400, '1000'] for x in seen[:5]), seen[:5])
            go.set(); await p.pg.wait_for_function("window.__ab3ath.S.screen === 'results' && !window.__ab3ath.S.scan.running", timeout=120000); i = await p.info(); check('the scan is as always', i['ok'] == 12 and not p.errs, [i['ok'], i['bad'], p.errs])


async def t_nocopier(b):
    print('an older Android without a place for copies (Chrome before 102): the page does not wait for the copier')
    if BROWSER == 'webkit': print(NO_DISK); return
    ua = (ANDROID % ('', '')).replace('Android 14', 'Android 12')
    async with Phone(b, user_agent=ua, service_workers='block') as p:
        await patched(p, 'if (!root) root = ', "if (!root) throw new TypeError('navigator.storage.getDirectory is not a function'); @", 'keep')
        await patched(p, 'async function decode(file) {', "async function decode(file) {\n  await new Promise((r) => setTimeout(r, 6000));")
        await p.open('?mode=cpu&lanes=1'); await p.pg.wait_for_function("window.__ab3ath.S.engine.state === 'ready'"); await p.pg.set_input_files('#picker', p.files('meetup')); t = time.time()
        await p.pg.wait_for_function("document.querySelectorAll('#scan-grid .t :is(img, canvas)').length >= 6", timeout=20000); took = round(time.time() - t, 1)
        check('quick pictures at once', took < 2.5 and not p.errs, [took, p.errs])


async def t_oldcanvas(b):
    print('a browser that always draws on the graphics chip (Chrome before 97): the scanner sets it up before the first photo, quick pictures go on the page as they are')
    if BROWSER == 'webkit': return
    GONE = "for (const c of [self.CanvasRenderingContext2D, self.OffscreenCanvasRenderingContext2D]) if (c) c.prototype.getContextAttributes = () => ({ alpha: true });"
    async with Phone(b, service_workers='block') as p:
        await p.ctx.add_init_script(GONE + ' delete window.ImageDecoder;'); await patched(p, 'async function firstPicture() {', GONE + '\n@')
        await p.open('?mode=cpu&lanes=1', ready=False)
        go = asyncio.Event()
        async def late(r): await go.wait(); await r.continue_()
        await p.ctx.route('**/models/*', late); await p.pg.reload(); await p.pg.set_input_files('#picker', p.files('meetup'))
        await p.pg.wait_for_function("document.querySelectorAll('#scan-grid .pending :is(img, canvas)').length >= 6", timeout=20000)
        got = await p.js("() => [...document.querySelectorAll('#scan-grid .pending :is(img, canvas)')].map((i) => [i.tagName, i.naturalWidth || i.width])"); check('as they are, and small', len(got) >= 6 and all(x[0] == 'CANVAS' and x[1] <= 300 for x in got), got)
        go.set(); await p.pg.wait_for_function("window.__ab3ath.S.screen === 'results' && !window.__ab3ath.S.scan.running", timeout=120000); i = await p.info(); check('the scan is as always', i['ok'] == 7 and not p.errs, [i['ok'], i['bad'], p.errs])


async def t_manylooks(b):
    print('200 photos while the models are still coming: every one gets a quick picture, and none of them raw, behind which Safari keeps the whole photo')
    async with Phone(b, service_workers='block') as p:
        go = asyncio.Event()
        async def late(r): await go.wait(); await r.continue_()
        await p.ctx.route('**/models/*', late); await p.open('?mode=cpu&lanes=1', ready=False); night = p.files('meetup'); t = time.time()
        await p.pg.set_input_files('#picker', [night[i % len(night)] for i in range(200)])
        try: await p.pg.wait_for_function("document.querySelectorAll('#scan-grid .pending :is(img, canvas)').length >= 200", timeout=60000)
        except Exception: pass
        raw, jpeg = await p.js("() => ['canvas', 'img'].map((x) => document.querySelectorAll('#scan-grid .pending ' + x).length)")
        check('all of them', raw + jpeg == 200 and raw == 0 and not p.errs, [raw, jpeg, round(time.time() - t, 1), p.errs])


async def t_original(b):
    print("an iPhone's original without a small copy inside is seen before the scanner is ready")
    if BROWSER != 'webkit': return # (Chrome cannot open HEIC)
    import tempfile
    from PIL import Image, ImageDraw
    with tempfile.TemporaryDirectory() as d: # JPEGs that say they are HEIC: this WebKit cannot open real ones
        im = Image.new('RGB', (3000, 4000), (30, 60, 200)); ImageDraw.Draw(im).rectangle([0, 0, 1500, 2000], fill=(220, 30, 30)); ex = Image.Exif(); ex[0x112] = 6
        im.rotate(90, expand=True).save(os.path.join(d, 'a.jpg'), exif=ex.tobytes()); os.rename(os.path.join(d, 'a.jpg'), os.path.join(d, 'a.heic')); open(os.path.join(d, 'b.heic'), 'wb').write(b'nothing' * 50)
        async with Phone(b, service_workers='block') as p:
            go = asyncio.Event()
            async def late(r): await go.wait(); await r.continue_()
            await p.ctx.route('**/models/*', late); await p.open('?mode=cpu&lanes=1', ready=False); await p.pg.set_input_files('#picker', [os.path.join(d, 'a.heic'), os.path.join(d, 'b.heic')] + p.files('meetup')[:2]); t = time.time()
            try: await p.pg.wait_for_function("document.querySelectorAll('#scan-grid .pending')[0].querySelector('img, canvas')?.naturalWidth", timeout=15000)
            except Exception: pass
            seen = await p.js("""() => [...document.querySelectorAll('#scan-grid .t')].map((t) => { const i = t.querySelector('img, canvas'); return i ? [(i.naturalWidth || i.width), (i.naturalHeight || i.height), i.style.transform] : null; })""")
            check('it is there, upright and small', bool(seen[0]) and seen[0][0] < seen[0][1] <= 700, [round(time.time() - t, 1), seen])
            check('a broken one stays grey', seen[1] is None, seen[1]); go.set()
            await p.pg.wait_for_function("window.__ab3ath.S.screen === 'results' && !window.__ab3ath.S.scan.running", timeout=90000); i = await p.info(); check('the scan is as always', i['ok'] == 3 and i['bad'] == 1 and not p.errs, [i['ok'], i['bad'], p.errs])


async def t_firstslow(b):
    print('one scanner is stuck at its first photo: in Safari the others go on')
    if BROWSER != 'webkit': return
    async with Phone(b, service_workers='block') as p: # 25 s, and the scanner cannot do anything else meanwhile, as on iOS 17.5
        await patched(p, "  const t = now(), how = {};", "  const t = now(), how = {}; if (!self.did) { self.did = true; if (await navigator.locks.request('one-stuck', { ifAvailable: true }, async (l) => { if (l) new Promise(() => {}); return !!l; }) && !self.name) { const c = await caches.open('stuck'); if (!await c.match('/x')) { await c.put('/x', new Response('1')); const e = now() + 25000; while (now() < e); } } }")
        await p.open('?mode=cpu&lanes=2'); await p.pg.wait_for_function("window.__ab3ath.S.engine.crew.length > 1 && window.__ab3ath.S.engine.crew.every((l) => l.ready)", timeout=60000)
        await p.pg.set_input_files('#picker', p.files('meetup') + p.files('party', 14)); t = time.time(); await p.pg.wait_for_timeout(15000); n = await p.js("() => window.__ab3ath.S.scan.done")
        check('photos are scanned while it is stuck', n >= 2, n); await p.pg.wait_for_function("window.__ab3ath.S.screen === 'results' && !window.__ab3ath.S.scan.running", timeout=90000); i = await p.info()
        check('and all of them in the end', i['ok'] == 21 and i['bad'] == 0 and not p.errs, [i['ok'], i['bad'], p.errs, round(time.time() - t)])


async def t_slowpick(b):
    import tempfile
    print('somebody waited for Safari to convert a whole night: the scan says how it goes faster')
    link = "() => { const l = document.querySelector('#scan-line button'); return l ? l.textContent : ''; }"
    async def pick(p, files):
        async with p.pg.expect_file_chooser() as fc: await p.pg.evaluate("document.getElementById('picker').click()")
        await (await fc.value).set_files(files); await p.pg.wait_for_function("window.__ab3ath.S.scan.running", timeout=20000)
    async with Phone(b, user_agent=IPHONE % ('18_7', '27.2'), service_workers='block') as p:
        night = p.files('meetup') + p.files('party', 15); again = "() => { document.getElementById('start-over').click(); }"
        await p.open('?mode=cpu'); await pick(p, night); say = await p.js(link); check('says it', say.startswith('Long wait?'), [len(night), say])
        await p.pg.wait_for_timeout(900); see = await p.js("() => { const l = document.querySelector('#scan-line button'), r = l.getBoundingClientRect(); return [getComputedStyle(l).color, r.top > 0 && r.bottom <= innerHeight && r.width > 100]; }"); check('and it can be seen', see == ['rgb(255, 255, 255)', True], see); await p.pg.screenshot(path=os.path.join(os.environ.get('SLOWSHOT') or tempfile.gettempdir(), 'slow1.png')); await p.pg.locator('#scan-line button').click(); await p.pg.wait_for_timeout(700)
        text = await p.js("() => [...document.querySelectorAll('#fa-steps li')].map(e => e.textContent)"); check('for the next time', text[0].startswith('Next time, choose photos, then tap') and text[0].endswith('at the bottom left'), text)
        await p.pg.screenshot(path=os.path.join(os.environ.get('SLOWSHOT') or tempfile.gettempdir(), 'slow2.png')); await p.pg.locator('#fa-pick').click(); await p.pg.wait_for_timeout(600)
        check('goes away, opens nothing', await p.pg.locator('#sheet-faster').is_hidden()); await p.done(); i = await p.info(); check('and the scan went on', i['ok'] == len(night) and i['bad'] == 0, [i['ok'], i['bad']])
        await pick(p, night); check('says it once', await p.js(link) == '', await p.js(link)); check('no errors', not p.errs, p.errs)
    for name, ua, n, heic in (('a few photos', IPHONE % ('18_7', '27.2'), 5, False), ('photos as they are', IPHONE % ('18_7', '27.2'), 22, True), ('iOS 16', IPHONE % ('16_6', '16.6'), 22, False), ('Android', ANDROID % ('', ''), 22, False)):
        async with Phone(b, user_agent=ua, service_workers='block') as p:
            files = (p.files('meetup') + p.files('party', 15))[:n]; await p.open('?mode=cpu'); await pick(p, originals(files) if heic else files); say = await p.js(link); check(name + ': nothing', say == '', say)


async def t_pickwords(b):
    print("the same guide, in the words of the phone's language")
    for lang, wants in (('fr-FR', 'Options, Actuel'), ('ar-TN', 'الخيارات, الحالي'), ('de-DE', 'Optionen, Aktuell'), ('zh-Hant-TW', '選項, 目前'), ('zh-CN', '选项, 当前'), ('en-GB', 'Options, Current'), ('sw-KE', 'Options, Current')):
        async with Phone(b, user_agent=IPHONE % ('18_7', '26.5'), locale=lang, service_workers='block') as p:
            await p.open('?mode=cpu', ready=False); await p.pg.locator('#pick-hint button').click(); await p.pg.wait_for_timeout(500)
            text = await p.js("() => [...document.querySelectorAll('#fa-steps b')].map(e => e.textContent).join(', ')"); first = await p.pg.locator('#fa-steps li').first.inner_text()
            check(lang, text == wants and first.rstrip().endswith('right' if lang[:2] == 'ar' else 'left') and not p.errs, [text, first, p.errs])


async def t_oldcss(b):
    print('a browser that does not know svh, dvh and :has() (Chrome before 105)')
    async def old(r):
        x = await r.fetch(); await r.fulfill(response=x, body=re.sub(r'(?<=\d)[sd]vh', 'xvh', await x.text()).replace(':has(', ':nohas('))
    async with Phone(b, service_workers='block') as p:
        await p.ctx.route('**/styles.css*', old); await p.open('?mode=cpu')
        size = await p.js("() => parseFloat(getComputedStyle(document.querySelector('.hero')).fontSize)"); check('the headline is large', size > 40, size)
        check('blue to the edge', await p.js("() => getComputedStyle(document.documentElement).backgroundColor") == 'rgb(31, 79, 163)')
        await p.pick(p.files('meetup', 2)); await p.done(); await p.pg.locator('.rows .pill').first.click(); await p.pg.wait_for_selector('.pill.done', timeout=15000); await p.pg.wait_for_timeout(500)
        check('Sent can be read', await p.js("() => getComputedStyle(document.querySelector('.pill.done').closest('.row')).backgroundColor") == 'rgba(0, 0, 0, 0)'); check('no errors', not p.errs, p.errs)


async def t_chip(b):
    async with Phone(b) as p:
        print('the graphics chip')
        await p.open(); i = await p.info()
        if not own(i): print(NO_CHIP); return
        await p.pick(p.files('meetup')); await p.done(); i = await p.info()
        check('scans', i['ok'] == 7 and i['bad'] == 0 and len(i['main']) == 6 and not p.errs, [i['stats'], i['main'], p.errs])
        await p.pick(p.files('party', 6), '#add-more'); await p.done(); i = await p.info(); check('and more photos', i['ok'] == 13 and i['dup'] == 0)
        await p.over(); await p.pg.reload(); await p.ready(); i = await p.info(); check('and on the next visit', own(i), i['stats']) # (over: with results on the screen no scanner is loaded)


async def t_chipgone(b):
    photos = Phone(b).files('party', 9)
    i, _ = await on_chip(b, 'the graphics chip goes away once', CHIP, CHIP + COUNT + "if (self.__n === 3 && !(await caches.has('gone'))) { await caches.open('gone'); chip.device.destroy(); }", photos)
    if i: check('starts again, stays on the graphics chip', i['mode'] == 'gpu' and i['ok'] == 9 and i['bad'] == 0 and i['dup'] == 0, i['log'])


async def t_chiplost(b):
    i, _ = await on_chip(b, 'the graphics chip goes away every time', CHIP, CHIP + COUNT + "if (self.__n === 3) chip.device.destroy();", Phone(b).files('party', 9))
    if i: check('on to the processor', i['mode'] == 'cpu' and i['ok'] == 9 and i['bad'] == 0 and i['dup'] == 0, i['log'])


async def t_chiphang(b):
    i, _ = await on_chip(b, 'the graphics chip never answers', CHIP, CHIP + COUNT + "if (self.__n === 3) await new Promise(() => {});", Phone(b).files('party', 9), ('gpu: 40,', 'gpu: 5,', 'scanner'))
    if i: check('on to the processor', i['mode'] == 'cpu' and i['ok'] == 9 and i['bad'] == 0 and i['dup'] == 0, i['log'])


async def t_chipwrong(b):
    photos = Phone(b).files('meetup')
    i, f = await on_chip(b, 'the graphics chip miscounts in half precision', WRONG, WRONG + "\n  if (chip && chip.half) data = data.map((v, i) => v + Math.sin(i));", photos)
    if i: check('goes on in full precision', f['stats']['runtime'] == 'own f32' and i['ok'] == 7 and len(i['main']) == 6, [f['stats'], i['main']])
    i, f = await on_chip(b, 'the graphics chip always miscounts', WRONG, WRONG + "\n  if (chip) data = data.map((v, i) => v + Math.sin(i));", photos)
    if i: check('caught before any photo', f['mode'] == 'cpu' and any('wrong numbers' in l for l in f['log']) and i['ok'] == 7, f['log'])


async def t_chipaway(b):
    print('locked phone or another app: the phone takes the graphics chip away')
    async with Phone(b, service_workers='block') as p:
        await patched(p, "  if (m.type === 'init') enqueue(", "  if (m.type === 'gone') { chip.device.destroy(); return; }\n  if (m.type === 'init') enqueue(")
        await p.pg.add_init_script(AWAY)
        await p.open(); i = await p.info()
        if not own(i): print(NO_CHIP); return
        await p.pick(p.files('bday')); await p.pg.wait_for_function('window.__ab3ath.S.scan.done >= 3', timeout=60000)
        await p.js("() => { window.__away(true); window.__ab3ath.S.engine.crew[0].w.postMessage({ type: 'gone' }); }"); await p.pg.wait_for_timeout(1500)
        n = await p.js('() => window.__ab3ath.S.scan.done'); await p.js('() => window.__away(false)'); await p.done(); i = await p.info()
        check('goes on where it was', i['mode'] == 'gpu' and n < 50 and i['ok'] == 50 and i['bad'] == 0 and i['dup'] == 0, [n, i['log']])


async def t_gpuwrong(b):
    print('the graphics chip returns wrong numbers')
    async with Phone(b, service_workers='block') as p:
        await p.open()
        if await p.js("async () => (await (await fetch('engine/worker.js')).text()).includes('gpu.js')"): print('        skipped: our own engine, see chipwrong'); return
    async with Phone(b, service_workers='block') as p:
        await p.pg.add_init_script(FAKE_GPU)
        async def handle(route):
            r = await route.fetch(); body = await r.text()
            body = body.replace("function checkError(data, rows, want) {", "function checkError(data, rows, want) {\n  if (self.__gpu) data = data.map((v, i) => v + Math.sin(i));")
            # no graphics chip in this browser's worker: the processor plays the part
            body = body.replace("  await pickRuntime(opts);", "  self.__gpu = opts.mode === 'gpu'; await pickRuntime(self.__gpu ? { ...opts, mode: 'safe' } : opts);")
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
        await p.pg.wait_for_function("window.__ab3ath.S.engine.offline", timeout=60000); i = await p.info(); await p.shot('offline')
        check('says so', 'connection' in i['text'], i['text'])
        await p.pick(p.files('meetup')); await p.pg.wait_for_timeout(1500) # (it tries once more first)
        try: await p.pg.wait_for_function("document.getElementById('scan-title').textContent === 'No connection'", timeout=20000)
        except Exception: pass # said below
        await p.shot('offline-scan')
        title, eta = await p.js("() => [document.getElementById('scan-title').textContent, document.getElementById('scan-eta').textContent]")
        check('photos wait', title == 'No connection' and 'back online' in eta, [title, eta])
        await p.ctx.unroute('**/models/**'); t = time.time()
        await p.done(); i = await p.info()
        check('goes on by itself', i['ok'] == 7, f"{time.time() - t:.0f} s, {i['ok']} photos, {i['text']}")
        check('no error', not p.errs, p.errs)


async def t_second(b):
    print('first visit, then a second one without a connection')
    class App(SimpleHTTPRequestHandler):
        protocol_version = 'HTTP/1.1'; gone = False; asked = []
        def __init__(self, *a, **k): super().__init__(*a, directory=os.environ.get('APPDIR') or os.path.dirname(os.path.abspath(PHOTOS)), **k)
        def log_message(self, *a): pass
        def do_GET(self):
            App.asked.append(self.path)
            if App.gone: self.close_connection = True; self.connection.close(); return
            super().do_GET()
    server = ThreadingHTTPServer(('127.0.0.1', 0), App); server.daemon_threads = True; server.handle_error = lambda *a: None
    threading.Thread(target=server.serve_forever, daemon=True).start()
    global URL
    old, URL = URL, f'http://localhost:{server.server_port}/'
    try:
        async with Phone(b) as p:
            await p.open('?mode=' + MODE); began = await p.js("() => !!navigator.serviceWorker && !!navigator.serviceWorker.controller")
            check('the first start does not wait for the service worker', not began)
            await p.pg.wait_for_function("navigator.serviceWorker.controller && window.__ab3ath.S.engine.settled", timeout=90000)
            for _ in range(60):
                names = await p.js("async () => { const out = []; for (const n of await caches.keys()) for (const r of await (await caches.open(n)).keys()) out.push(n.replace('ab3ath-', '') + ' ' + r.url.split('/').pop()); return out; }")
                if sum('shell' in n for n in names) >= 22: break
                await p.pg.wait_for_timeout(250)
            check('everything is saved on the phone', sum('shell' in n for n in names) >= 22 and sum('runtime' in n for n in names) >= 2 and sum('models' in n for n in names) >= 7, [len(names)] + [n for n in names if 'shell' not in n])
            App.gone = True; App.asked.clear(); t = time.time()
            await p.open('?mode=' + MODE); i = await p.info(); await p.shot('second')
            check('opens without a connection', i['stats'], [f'{time.time() - t:.1f} s', i['text'], App.asked])
            await p.pg.wait_for_function('window.__ab3ath.S.engine.crew.filter(l => l.ready).length === %d' % (LANES if MODE == 'cpu' else 1), timeout=60000)
            looks = await p.js("async () => { await Promise.all(['16px Inter', '800 40px \"Inter Hero\"'].map((f) => document.fonts.load(f, 'a'))); return [getComputedStyle(document.body).backgroundColor, [...document.fonts].filter(f => f.status === 'loaded').length, [...document.images].filter(m => m.src && m.complete && !m.naturalWidth).length]; }")
            # (asked for by name: WebKit lets go of letters when the PC is short of memory, and fetches them again when it draws)
            check('with its letters and faces', looks[1] >= 2 and looks[2] == 0, looks)
            await p.pick(p.files('meetup')); await p.done(); i = await p.info()
            check('and checks photos', i['ok'] == 7 and len(i['main']) == 6, i['title'])
            check('no errors', not p.errs, p.errs)
    finally: URL = old; server.shutdown()


async def t_library(b):
    print('the server of the runtime does not answer, or is not there')
    async with Phone(b, service_workers='block') as p: await p.open('?mode=' + MODE) # so that the files are in memory (see library) and a slow connection of the PC does not count
    for how in ('never answers', 'is blocked'):
        async with Phone(b, service_workers='block') as p:
            seen = []
            async def jsdelivr(route):
                seen.append('jsdelivr')
                if how == 'is blocked': await route.abort()
            async def unpkg(route): seen.append('unpkg'); await route.fallback()
            await p.ctx.route('https://cdn.jsdelivr.net/**', jsdelivr); await p.ctx.route('https://unpkg.com/**', unpkg)
            t = time.time(); await p.open('?mode=' + MODE); i = await p.info(); s = time.time() - t
            check('starts when the first one ' + how, i['stats'] and s < (25 if how == 'never answers' else 12), [f'{s:.1f} s', Counter(seen)])
            if how == 'is blocked': await p.pick(p.files('meetup')); await p.done(); i = await p.info(); check('and checks photos', i['ok'] == 7 and len(i['main']) == 6, i['title'])


async def opened(b, routes, wait=40, fast=False):
    """Opens the app with a hand in the way of some of its files. routes: pattern -> what to do with the nth request."""
    def on(fn, count):
        async def handle(route): count.append(1); await fn(route, len(count))
        return handle
    async with Phone(b, service_workers='block') as p:
        for pattern, fn in routes.items(): await p.ctx.route(pattern, on(fn, []))
        if fast: # the watchdog of the page, in a hurry
            async def page(r):
                a = await r.fetch(); await r.fulfill(response=a, body=(await a.text()).replace('setTimeout(again, 30000)', 'setTimeout(again, 4000)'))
            await p.ctx.route(URL, page)
        t = time.time(); texts = []; up = blue = None
        await p.pg.goto(URL, wait_until='commit')
        while time.time() - t < wait:
            try: up, text, blue = await p.js("() => [!!(window.__ab3ath && window.__ab3ath.S.engine.stats), (document.getElementById('engine-text') || {}).textContent, document.body && getComputedStyle(document.body).backgroundColor]")
            except Exception: await p.pg.wait_for_timeout(100); continue # in the middle of opening
            if text and (not texts or texts[-1] != text): texts.append(text)
            if up: break
            await p.pg.wait_for_timeout(200)
        return up, blue, texts, round(time.time() - t, 1)


async def t_lost(b):
    print("bad wifi loses one of the app's own files")
    async def twice(r, n): await (r.abort() if n <= 2 else r.continue_())
    async def once(r, n): await (r.abort() if n == 1 else r.continue_())
    up, blue, texts, s = await opened(b, {'**/engine/group.js*': twice})
    check('starts by itself when the file can be had again', up, [s, texts])
    async def thrice(r, n): await (r.abort() if n <= 3 else r.continue_())
    up, blue, texts, s = await opened(b, {'**/app.js*': thrice})
    check('says that there is no connection meanwhile', up and any('No connection' in t for t in texts), [s, texts])
    up, blue, texts, s = await opened(b, {'**/styles.css*': once})
    check('gets its looks back', up and blue == 'rgb(31, 79, 163)', [s, blue])


async def t_stuck(b):
    print('one of the files never arrives, or cannot run')
    async def later(r, n):
        if n > 1: await r.continue_() # the first one is left without an answer
    up, blue, texts, s = await opened(b, {'**/engine/scanner.js*': later}, fast=True)
    check('does not wait for ever for a file', up, [s, texts])
    async def broken(r, n): await r.fulfill(status=200, content_type='text/javascript', body='null.x;')
    up, blue, texts, s = await opened(b, {'**/app.js*': broken}, wait=6, fast=True)
    check('says why it could not start', texts and 'could not start here' in texts[-1], texts)
    async def new(r, n): await r.fulfill(status=200, content_type='text/javascript', body='let a = 1 ?!? 2;')
    up, blue, texts, s = await opened(b, {'**/app.js*': new}, wait=6, fast=True)
    check('says that the browser is too old', texts and 'too old' in texts[-1], texts)


FACES, PEOPLE = (['scrfd.onnx'], ['yolox_nano.onnx']) if not os.path.exists(os.path.join(os.environ.get('APPDIR') or os.path.dirname(os.path.abspath(PHOTOS)), 'models', 'faces.q8')) else (['faces.onnx', 'faces.q8'], ['people.onnx', 'people.q8'])


class BadWifi(SimpleHTTPRequestHandler):
    """The app on a party's wifi: one file pauses for ever after 512 KB, one breaks off, one is answered by a login page."""
    protocol_version = 'HTTP/1.1'
    asked = []
    def log_message(self, *a): pass
    def do_HEAD(self): self.send_response(200); self.send_header('Content-Type', 'application/octet-stream'); self.send_header('Content-Length', '0'); self.end_headers()
    def do_GET(self):
        path = self.path.split('?')[0]; name = path.split('/')[-1]; full = os.path.join(os.environ.get('APPDIR') or os.path.dirname(os.path.abspath(PHOTOS)), path.lstrip('/') or 'index.html')
        if not os.path.isfile(full): self.send_error(404); return
        first = name not in [a[0] for a in self.asked]
        with open(full, 'rb') as f: data = f.read()
        start = int((self.headers.get('Range') or 'bytes=0-')[6:].split('-')[0]); part = data[start:]
        if '/models/' in path: self.asked.append((name, start))
        if name == PEOPLE[-1] and first:
            part = b'<html>Welcome to the wifi. Please sign in.</html>'; self.send_response(200); self.send_header('Content-Type', 'text/html')
        else:
            self.send_response(206 if start else 200); self.send_header('Content-Type', self.guess_type(full))
            if start: self.send_header('Content-Range', f'bytes {start}-{len(data) - 1}/{len(data)}')
        self.send_header('Content-Length', str(len(part))); self.end_headers()
        try:
            if name == 'mbf.q8' and first: self.wfile.write(part[:524288]); self.wfile.flush(); time.sleep(45); self.close_connection = True; return
            if name == FACES[-1] and first: self.wfile.write(part[:400000]); self.wfile.flush(); self.close_connection = True; self.connection.close(); return
            self.wfile.write(part)
        except OSError: pass


class Squeezed(BadWifi):
    """One file breaks off, and the rest of it comes out of a compressed copy, as GitHub answers a browser that takes those."""
    asked = []; code = 206
    def do_GET(self):
        path = self.path.split('?')[0]; name = path.split('/')[-1]
        if name != 'mbf.q8': return super().do_GET()
        with open(os.path.join(os.environ.get('APPDIR') or os.path.dirname(os.path.abspath(PHOTOS)), path.lstrip('/')), 'rb') as f: data = f.read()
        start = int((self.headers.get('Range') or 'bytes=0-')[6:].split('-')[0]); first = name not in [a[0] for a in self.asked]
        self.asked.append((name, start)); small = gzip.compress(data, 1)
        if start: part = small[start:] if self.code == 206 else b''; self.send_response(self.code); self.send_header('Content-Encoding', 'gzip'); self.send_header('Content-Range', f'bytes {start}-{len(small) - 1}/{len(small)}' if part else f'bytes */{len(small)}')
        else: part = data; self.send_response(200)
        self.send_header('Content-Type', 'application/octet-stream'); self.send_header('Content-Length', str(len(part))); self.end_headers()
        try: self.wfile.write(part[:900000] if first else part); self.wfile.flush()
        except OSError: pass
        if first: self.close_connection = True; self.connection.close()


async def t_squeezed(b):
    global URL
    for code, what in ((206, 'a useless piece'), (416, 'nothing')):
        print(f'the rest of a file is asked for, and {what} comes')
        kind = type('S', (Squeezed,), {'asked': [], 'code': code})
        server = ThreadingHTTPServer(('127.0.0.1', 0), kind); server.daemon_threads = True; server.handle_error = lambda *a: None
        threading.Thread(target=server.serve_forever, daemon=True).start()
        old, URL = URL, f'http://localhost:{server.server_port}/'
        try:
            async with Phone(b) as p:
                t = time.time(); await p.open('?mode=cpu'); i = await p.info(); s = time.time() - t
                check('starts anyway', i['stats'] and s < 40, (f'{s:.0f} s', kind.asked, '' if i['stats'] else i['log']))
        finally: URL = old; server.shutdown()


class Gone(BadWifi):
    """The connection goes away in the middle of the biggest file, and is back 8 seconds later."""
    asked = []; since = 0
    def away(self): return self.since and time.time() - type(self).since < 8
    def drop(self): self.close_connection = True; self.connection.close()
    def do_HEAD(self): self.drop() if self.away() else super().do_HEAD()
    def do_GET(self):
        path = self.path.split('?')[0]; name = path.split('/')[-1]
        if self.away(): return self.drop()
        if '/models/' not in path or name != 'mbf.q8': return super().do_GET()
        with open(os.path.join(os.environ.get('APPDIR') or os.path.dirname(os.path.abspath(PHOTOS)), path.lstrip('/')), 'rb') as f: data = f.read()
        start = int((self.headers.get('Range') or 'bytes=0-')[6:].split('-')[0]); part = data[start:]; self.asked.append((name, start))
        self.send_response(206 if start else 200); self.send_header('Content-Type', 'application/octet-stream'); self.send_header('Content-Length', str(len(part)))
        if start: self.send_header('Content-Range', f'bytes {start}-{len(data) - 1}/{len(data)}')
        self.end_headers()
        try: self.wfile.write(part if self.since else part[:2000000]); self.wfile.flush()
        except OSError: pass
        if not self.since: time.sleep(1); type(self).since = time.time(); self.drop()


async def t_gone(b):
    print('the connection goes away for 8 seconds in the middle of a file')
    global URL
    kind = type('G', (Gone,), {'asked': [], 'since': 0})
    server = ThreadingHTTPServer(('127.0.0.1', 0), kind); server.daemon_threads = True; server.handle_error = lambda *a: None
    threading.Thread(target=server.serve_forever, daemon=True).start()
    old, URL = URL, f'http://localhost:{server.server_port}/'
    try:
        async with Phone(b) as p:
            t = time.time(); await p.open('?mode=cpu'); s = time.time() - t; big = [a for a in kind.asked if a[0] == 'mbf.q8']
            check('ready soon after it is back', s < 30, f'{s:.0f} s')
            if BROWSER != 'webkit': check('goes on from where it stopped', len(big) == 2 and big[1][1] > 1000000, big) # (WebKit forgets what came before a break)
    finally: URL = old; server.shutdown()


class Slow(BadWifi):
    """The biggest file comes slowly: 200 KB every half second."""
    asked = []; slow = True
    def do_GET(self):
        path = self.path.split('?')[0]; name = path.split('/')[-1]
        if '/models/' not in path or name != 'mbf.q8': return super().do_GET()
        with open(os.path.join(os.environ.get('APPDIR') or os.path.dirname(os.path.abspath(PHOTOS)), path.lstrip('/')), 'rb') as f: data = f.read()
        start = int((self.headers.get('Range') or 'bytes=0-')[6:].split('-')[0]); part = data[start:]; self.asked.append((name, start))
        self.send_response(206 if start else 200); self.send_header('Content-Type', 'application/octet-stream'); self.send_header('Content-Length', str(len(part)))
        if start: self.send_header('Content-Range', f'bytes {start}-{len(data) - 1}/{len(data)}')
        self.end_headers()
        try:
            for k in range(0, len(part), 200000):
                self.wfile.write(part[k:k + 200000]); self.wfile.flush()
                if type(self).slow: time.sleep(.5)
        except OSError: pass


class Profile:
    """A browser with a profile on the disk. Without one, WebKit forgets everything it saved when the page is left."""
    def __init__(self, b): self.type = b.browser_type
    async def new_context(self, **kw): return await self.type.launch_persistent_context(tempfile.mkdtemp(), **kw)


PIECES = """async () => { let n = 0; for (const c of await caches.keys()) for (const r of await (await caches.open(c)).keys()) if (/[?]piece=/.test(r.url)) n++; return n; }"""
WHOLE = """async () => { for (const c of await caches.keys()) for (const r of await (await caches.open(c)).keys()) if (/mbf[.]q8$/.test(r.url)) return [...new Uint8Array(await crypto.subtle.digest('SHA-256', await (await (await caches.open(c)).match(r)).arrayBuffer()))].map(x => x.toString(16).padStart(2, '0')).join(''); return ''; }"""
async def t_pieces(b):
    print('the page is closed in the middle of a slow download, and opened again')
    global URL
    import hashlib
    kind = type('W', (Slow,), {'asked': [], 'slow': True})
    server = ThreadingHTTPServer(('127.0.0.1', 0), kind); server.daemon_threads = True; server.handle_error = lambda *a: None
    threading.Thread(target=server.serve_forever, daemon=True).start()
    old, URL = URL, f'http://localhost:{server.server_port}/'
    try:
        async with Phone(Profile(b)) as p:
            await p.open('?mode=cpu', ready=False); n = 0
            for _ in range(32): # the whole file takes 9 seconds
                n = await p.js(PIECES)
                if n >= 2: break
                await p.pg.wait_for_timeout(250)
            check('a slow download is kept piece by piece', n >= 2, n)
            await p.pg.close(); kind.asked.clear(); kind.slow = False; await p.new_page(); t = time.time(); await p.open('?mode=cpu'); s = time.time() - t
            big = [a for a in kind.asked if a[0] == 'mbf.q8']; check('the next visit goes on from there', len(big) == 1 and big[0][1] >= 2 * 1048576, (big, f'{s:.0f} s'))
            for _ in range(20):
                left, whole = await p.js(PIECES), await p.js(WHOLE)
                if whole and not left: break
                await p.pg.wait_for_timeout(250)
            with open(os.path.join(os.environ.get('APPDIR') or os.path.dirname(os.path.abspath(PHOTOS)), 'models/mbf.q8'), 'rb') as f: want = hashlib.sha256(f.read()).hexdigest()
            check('the file is right, and the pieces are gone', whole == want and left == 0, (whole[:8], want[:8], left))
            i = await p.info(); check('the scanners start', bool(i['stats']))
            await p.js("async () => { const c = await caches.open((await caches.keys()).find(k => /models/.test(k))), u = (await c.keys()).find(r => /mbf[.]q8$/.test(r.url)).url; for (const i of [0, 2]) await c.put(u + '?piece=' + i, new Response(new Uint8Array(1048576))); }")
            await p.pg.reload(); await p.ready()
            for _ in range(20):
                left = await p.js(PIECES)
                if not left: break
                await p.pg.wait_for_timeout(250)
            check('pieces left behind are tidied up', left == 0, left)
        kind.asked.clear()
        async with Phone(b) as p:
            await p.open('?mode=cpu'); check('a fast download writes no pieces', await p.js(PIECES) == 0); whole = ''
            for _ in range(20):
                whole = await p.js(WHOLE)
                if whole: break
                await p.pg.wait_for_timeout(250)
            check('and is saved whole', whole == want, (whole[:8], want[:8]))
    finally: URL = old; server.shutdown()


async def t_badwifi(b):
    print('bad wifi on the first visit')
    BadWifi.asked = []
    server = ThreadingHTTPServer(('127.0.0.1', 0), BadWifi); server.daemon_threads = True; server.handle_error = lambda *a: None
    threading.Thread(target=server.serve_forever, daemon=True).start()
    global URL
    old, URL = URL, f'http://localhost:{server.server_port}/'
    try:
        async with Phone(b) as p:
            t = time.time(); await p.open('?mode=cpu'); i = await p.info(); s = time.time() - t
            asked = BadWifi.asked
            check('starts anyway', i['stats'], i['log'] if not i['stats'] else f'{s:.0f} s')
            check('a pause costs seconds, not a minute', s < 40, f'{s:.0f} s')
            check('goes on from where it stopped', ('mbf.q8', 524288) in asked and Counter(n for n, _ in asked)[FACES[-1]] == 2, asked) # (WebKit forgets what came before a break)
            check('a login page is not a model', Counter(n for n, _ in asked)[PEOPLE[-1]] == 2)
            await p.pg.wait_for_timeout(1500)
            kept = await p.js("""async () => { const o = {}; for (const c of await caches.keys()) if (!/shell/.test(c)) { const s = await caches.open(c); for (const r of await s.keys()) o[r.url.split('/').pop()] = (await (await s.match(r)).arrayBuffer()).byteLength; } return o; }""")
            check('saved on the phone', kept.get('mbf.q8') == 3500824 and kept.get(PEOPLE[-1]) in (3659407, 1024904) and any(k.endswith('.wasm') for k in kept), kept)
            n = len(asked); await p.open('?mode=cpu'); i = await p.info()
            check('the next visit downloads nothing', len(asked) == n, asked[n:])
            await p.pick(p.files('meetup')); await p.done(); i = await p.info(); check('and works', i['ok'] == 7 and len(i['main']) == 6)
    finally:
        URL = old; server.shutdown()


async def main():
    async with async_playwright() as pw:
        b = await getattr(pw, BROWSER).launch(**({'channel': os.environ['CHANNEL']} if os.environ.get('CHANNEL') else {}))  # CHANNEL=chromium: with this PC's graphics chip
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

if __name__ == '__main__': asyncio.run(main())
