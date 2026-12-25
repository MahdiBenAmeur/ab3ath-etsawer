"""lab/hand.py <log.jsonl> <run name> <how many photos>: uses the app on a running Android the way a person does. It taps "Choose
photos", picks them in the phone's own photo picker, waits for the results and sends one person their photos. The page writes
down what it sees (autotest.js, hand=1), this one what is on the screen and how long the phone took."""
import json, os, re, subprocess, sys, time
LOG, RUN, N = sys.argv[1], sys.argv[2], int(sys.argv[3])
OUT, steps = os.path.dirname(LOG), 0


def adb(*a, wait=60):
    try: return subprocess.run(['adb', *a], capture_output=True, timeout=wait).stdout
    except subprocess.TimeoutExpired: return b''


def say(kind, **more):
    line = json.dumps({'kind': kind, 'ms': int(time.time() * 1000), **more}); print('ROBOT', line[:300], flush=True)
    open(f'{OUT}/{RUN}.robot.jsonl', 'a', encoding='utf-8').write(line + '\n')


def page(kind):
    if not os.path.exists(LOG): return []
    return [r for r in (json.loads(l) for l in open(LOG, encoding='utf-8') if l.startswith('{') and f'"{kind}"' in l) if r.get('kind') == kind]


def until(kind, seconds, before=0):
    end = time.time() + seconds
    while time.time() < end:
        if len(page(kind)) > before: return True
        time.sleep(0.4)
    return False


def things():
    """Everything on the screen that has a name, with its place."""
    for _ in range(3):
        adb('shell', 'rm', '-f', '/sdcard/w.xml'); adb('shell', 'uiautomator', 'dump', '/sdcard/w.xml')
        s = adb('exec-out', 'cat', '/sdcard/w.xml').decode('utf-8', 'replace')
        if '<node' in s: break
        time.sleep(1)
    out = []
    for node in re.findall(r'<node [^>]*>', s):
        d = {k.replace('content-', '').replace('resource-', ''): v.replace('&amp;', '&').replace('&#10;', ' ') for k, v in re.findall(r'([\w-]+)="([^"]*)"', node)}
        b = [int(v) for v in re.findall(r'-?\d+', d.get('bounds', '0 0 0 0'))]
        out.append({'text': d.get('text', ''), 'desc': d.get('desc', ''), 'id': d.get('id', ''), 'cls': d.get('class', '').split('.')[-1], 'pkg': d.get('package', ''), 'on': 'true' in (d.get('selected'), d.get('checked')), 'x': b[0], 'y': b[1], 'w': b[2] - b[0], 'h': b[3] - b[1]})
    return out


def look(what, seen=None):
    global steps
    steps += 1; at = f'{OUT}/{RUN}.{steps:02d}-{what}'
    open(at + '.png', 'wb').write(adb('exec-out', 'screencap', '-p'))
    if seen is not None: open(at + '.txt', 'w', encoding='utf-8').write('\n'.join(f"{t['cls']} '{t['text']}' desc '{t['desc']}' id '{t['id']}' {t['pkg']} {t['x']},{t['y']} {t['w']}x{t['h']}" for t in seen if t['text'] or t['desc'] or t['id']))


def tap(t, why=''):
    say('tap', label=(t['text'] or t['desc'] or t['id'])[:80], at=[t['x'] + t['w'] // 2, t['y'] + t['h'] // 2], why=why)
    adb('shell', 'input', 'tap', str(t['x'] + t['w'] // 2), str(t['y'] + t['h'] // 2))


def named(seen, pattern):
    return [t for t in seen if t['w'] > 4 and t['h'] > 4 and (re.search(pattern, t['text']) or re.search(pattern, t['desc']))]


def button(what, pattern):
    """A button of the page. Chrome names what is in the page only from the second time somebody asks, new versions never:
    then the page's own word for where it is (autotest.js), counted from the browser's bar above it."""
    seen = []
    for _ in range(3):
        seen = things(); b = named(seen, pattern)
        if b: return b[-1] if what == 'pick' else b[0], seen
        time.sleep(1.5)
    at = [r['data']['at'] for r in page('place') if r['data']['what'] == what]; web = [t for t in seen if t['desc'] == 'Web View' or t['cls'] == 'WebView']
    if not at or not web: return None, seen
    x, y, _, high, k = at[-1]; w = web[0]; bar = [t for t in seen if t['id'].endswith(':id/toolbar') and t['h'] > 60]
    top = bar[0]['y'] + bar[0]['h'] if bar else w['y'] + w['h'] - round(high * k)
    return {'text': f'{what} (where the page says)', 'desc': '', 'id': '', 'x': w['x'] + round(x * k) - 4, 'y': top + round(y * k) - 4, 'w': 8, 'h': 8}, seen


def activity():
    s = adb('shell', 'dumpsys', 'activity', 'activities').decode('utf-8', 'replace')
    m = re.search(r'(?:topResumedActivity|mResumedActivity|ResumedActivity)[^\n]*?(\S+/\S+)', s); return m.group(1) if m else '?'


def apart(cells):
    """The photos on the screen, each once, from the top left."""
    places = []
    for c in sorted(cells, key=lambda t: (t['y'] // 40, t['x'])):
        if not any(abs(c['x'] - p['x']) < 40 and abs(c['y'] - p['y']) < 40 for p in places): places.append(c)
    return places


def pick():
    """Picks photos, whatever this Android opens for it."""
    chosen, before, start, tried = False, len(page('picked')), time.time(), set()
    while time.time() - start < (150 if N <= 20 else 500):
        seen = things(); who = activity(); W = max((t['x'] + t['w'] for t in seen), default=1080)
        if len(page('picked')) > before: return True
        ask = named(seen, r'^(While using the app|WHILE USING THE APP|Only this time|Allow all|ALLOW|Allow|Got it|GOT IT)$')
        if ask: look('question', seen); tap(ask[0], 'a question'); time.sleep(2); continue
        cells = lambda seen, W: [t for t in seen if 0.15 * W < t['w'] < 0.55 * W and 0.6 < t['w'] / max(1, t['h']) < 1.7 and t['y'] > 150 and not re.search(r'(?i)camera|browse|gallery|special', t['id'] + t['desc'] + t['text'])
                 and (re.search(r'(?i)thumbnail|bitmap|icon_thumb', t['id']) or re.search(r'(?i)^(photo|image|picture)|taken|\.jpg|IMG_', t['desc'] + ' ' + t['text']))]
        places = apart(cells(seen, W))
        if places and not chosen and 'google.android.photopicker' in who and 'up' not in tried: # it opens at half height, and its bar would lie on the last row
            tried.add('up'); H = max(t['y'] + t['h'] for t in seen); adb('shell', 'input', 'swipe', str(W // 2), str(min(c['y'] for c in places) - 60), str(W // 2), str(int(H * 0.08)), '400'); time.sleep(2); continue
        marked = lambda seen, c: c['on'] or any((t['desc'] == 'Selected' or t['id'].endswith(':id/selected')) and c['x'] <= t['x'] < c['x'] + c['w'] and c['y'] <= t['y'] < c['y'] + c['h'] for t in seen)
        if places and not chosen:
            look('picker', seen); say('picker', screen=who, cells=len(places), first=places[0]['desc'] or places[0]['id'])
            files = 'documentsui' in who
            counts = lambda seen: max([int(m.group()) for t in seen for m in [re.match(r'\d+(?= (photo|item|video))', t['desc'])] if m] or [0])
            if N > 20: # a whole night: everything on the screen, then the next screen
                counts = lambda seen: max([int(m.group(1)) for t in seen for x in (t['text'], t['desc']) for m in [re.search(r'^(\d+) (?:photo|item|video|selected)|(?:add|done|selected)\D{0,3}(\d+)', x, re.I)] if m and m.group(1)] + [int(m.group(1)) for t in seen for m in [re.search(r'(?i)(?:add|done|view selected)\s*\((\d+)\)', t['text'])] if m] or [0])
                just = set() # tapped a moment ago: a row whose ticks cannot be seen would be ticked and unticked for ever (Android 16)
                for turn in range(40):
                    seen = things(); H = max(t['y'] + t['h'] for t in seen); low = min([t['y'] for t in named(seen, r'(?i)^(done|add|deselect all|view selected)\b') if t['y'] > H / 2] + [H * 0.82]) - 20; got = counts(seen)
                    all_ = apart(cells(seen, W)); tall = max([c['h'] for c in all_] or [0]) # (a row half under a bar hides its ticks)
                    free = [c for c in all_ if c['h'] > 0.9 * tall and not marked(seen, c) and c['y'] + c['h'] // 2 < low and (c['x'], c['y']) not in just]; just = {(c['x'], c['y']) for c in free[:N - got]}
                    print('turn', turn, 'chosen', got, 'free', len(free), flush=True)
                    if got >= N: break
                    if not free: adb('shell', 'input', 'swipe', str(W // 2), str(int(H * 0.75)), str(W // 2), str(int(H * 0.30)), '900'); time.sleep(1.2); continue
                    for c in free[:N - got]: adb('shell', 'input', 'tap', str(c['x'] + c['w'] // 2), str(c['y'] + c['h'] // 2)); time.sleep(0.35)
                chosen = True; seen = things(); look('chosen', seen); here = time.time(); phone = adb('shell', 'date', '+%s%3N').decode().strip(); there = time.time()
                say('chosen', chosen=counts(seen), cells=len(places)); say('clock', phone=phone, here=int((here + there) * 500)); continue
            if 'google.android.photopicker' in who: # Android 16: it misses quick taps while it moves. Counts what is really chosen
                for turn in range(9):
                    seen = things(); H = max(t['y'] + t['h'] for t in seen); low = min([t['y'] for t in named(seen, r'^(Done|Deselect all)$')] or [H * 0.86]) - 20
                    free = [c for c in apart(cells(seen, W)) if not marked(seen, c) and c['y'] + c['h'] // 2 < low]
                    if counts(seen) >= N: break
                    if not free: adb('shell', 'input', 'swipe', str(W // 2), str(int(H * 0.65)), str(W // 2), str(int(H * 0.40)), '900'); time.sleep(1.5); continue
                    for c in free[:min(4, N - counts(seen))]: adb('shell', 'input', 'tap', str(c['x'] + c['w'] // 2), str(c['y'] + c['h'] // 2)); time.sleep(0.8)
                chosen = True; seen = things(); look('chosen', seen); say('chosen', chosen=counts(seen), cells=len(places)); continue
            for i, c in enumerate(places[:N]):
                x, y = str(c['x'] + c['w'] // 2), str(c['y'] + c['h'] // 2)
                if files and i == 0: adb('shell', 'input', 'swipe', x, y, x, y, '900')
                else: adb('shell', 'input', 'tap', x, y)
                time.sleep(0.25)
            chosen = True; count = min(N, len(places)); time.sleep(1.5); seen = things()
            for _ in range(3): # further down, where the picker says which ones are chosen
                now = apart(cells(seen, W)); H = max(t['y'] + t['h'] for t in seen)
                if count >= N or files or not any(marked(seen, c) for c in now): break
                adb('shell', 'input', 'swipe', str(W // 2), str(int(H * 0.72)), str(W // 2), str(int(H * 0.40)), '900'); time.sleep(1.5); seen = things()
                for c in [c for c in apart(cells(seen, W)) if not marked(seen, c) and c['y'] + c['h'] < H * 0.84][:N - count]: adb('shell', 'input', 'tap', str(c['x'] + c['w'] // 2), str(c['y'] + c['h'] // 2)); count += 1; time.sleep(0.25)
                time.sleep(1); seen = things()
            look('chosen', seen); say('chosen', chosen=count, cells=len(places))
        if chosen:
            add = [t for t in named(seen, r'(?i)^(add|done|select|open|choose|ok)\b') if t['cls'] in ('Button', 'TextView', 'View')]
            if add:
                b = add[-1]; say('add', label=b['text'] or b['desc']); at = time.time()
                adb('shell', 'input', 'tap', str(b['x'] + b['w'] // 2), str(b['y'] + b['h'] // 2))
                came = until('picked', 90, before); say('back', seconds=round(time.time() - at, 2), got=came)
                if not came: look('nothing-came', things())
                return came
        way = [t for t in named(seen, r'(?i)^(photos|files|gallery|media picker|photos & videos|browse|documents)$') if t['pkg'] not in ('com.android.chrome', 'org.chromium.chrome') or 'ChooserActivity' in who]
        new = [t for t in way if (t['text'] or t['desc']) not in tried]
        if new and not places: look('which', seen); tried.add(new[0]['text'] or new[0]['desc']); tap(new[0], 'which app'); time.sleep(2.5); continue
        time.sleep(1)
    look('no-picker', things()); say('no photos', screen=activity()); return False


def give():
    """The share sheet is open: taps "A friend" (lab/friend, it stands in for WhatsApp), reads what arrived there, and comes back."""
    time.sleep(5); seen = things(); look('sheet', seen); who = activity()
    say('sheet', screen=who, says=[t['text'] for t in seen if t['text']][:14])
    W, H = max((t['x'] + t['w'] for t in seen), default=1080), max((t['y'] + t['h'] for t in seen), default=2200)
    for k in range(6):
        there = named(seen, r'^A friend$')
        if there: break
        more = named(seen, r'(?i)^more$'); row = named(seen, r'^(Gmail|Messages|Bluetooth)$')
        if more and k < 3: tap(more[0], 'more apps')
        elif row and k < 3: adb('shell', 'input', 'swipe', str(int(W * 0.9)), str(row[0]['y']), str(int(W * 0.1)), str(row[0]['y']), '300') # older Chrome: "More" is at the end of the row
        else: adb('shell', 'input', 'swipe', str(W // 2), str(int(H * 0.8)), str(W // 2), str(int(H * 0.35)), '300')
        time.sleep(2.5); seen = things()
    if not there: look('no-friend', seen); say('missing', labels=['A friend']); adb('shell', 'input', 'keyevent', '4'); return False
    time.sleep(1.5); there = named(things(), r'^A friend$') or there # the list still moves while it fills
    heard = lambda: re.findall(r'friend *: (got .*)', adb('logcat', '-d', '-s', 'friend:I').decode('utf-8', 'replace'))
    before, got = len(heard()), ''; tap(there[0], 'the app that gets the photos')
    for _ in range(30):
        if len(heard()) > before: got = heard()[-1].strip(); break
        time.sleep(1)
    look('friend'); say('friend', got=got[:400])
    adb('shell', 'input', 'keyevent', '4'); time.sleep(3); look('back', things()); return True


def comes_back():
    """The phone closes the page, or the whole browser, while the person is in another app. Are the photos back without choosing them
    again, and can they still be sent?"""
    who = activity().split('/')[0]
    if who not in ('com.android.chrome', 'org.chromium.chrome'): say('no way back', screen=who); return
    adb('root', wait=20); time.sleep(4); adb('wait-for-device', wait=30); adb('reverse', 'tcp:8080', 'tcp:8080')
    for what, how in (('page killed', ['shell', 'pkill -9 -f sandboxed_process']), ('browser killed', ['shell', 'am', 'kill', who])):
        before, start = len(page('scanned')), time.time()
        adb('shell', 'input', 'keyevent', '3'); time.sleep(3); adb(*how); time.sleep(2)
        left = adb('shell', 'pidof', who).decode().strip()
        adb('shell', 'monkey', '-p', who, '-c', 'android.intent.category.LAUNCHER', '1'); t = time.time()
        came = until('scanned', 60, before); s = page('scanned')[-1]['data'] if came else {}
        say('comes back', after=what, came=came, seconds=round(time.time() - t, 1), photos=s.get('photos'), main=s.get('main'), still=left[:20]); time.sleep(2); look('back-' + what.replace(' ', '-'), things())
        if not came: return
    send, seen = button('send', r'^Send \d+ photos? to '); before = len(page('share'))
    if not send: say('missing', labels=['Send, after coming back']); return
    tap(send); until('share', 25, before); give()


def main():
    say('run', name='app')
    if not until('ready', 150): look('not-ready', things()); say('no page'); return
    b, seen = button('pick', r'^Choose photos$'); look('home', seen)
    if not b: say('no button', labels=['Choose photos']); return
    tap(b); time.sleep(3)
    if not pick(): return
    say('scanned', came=until('scanned', 240)); time.sleep(2)
    for turn in range(3): # the browser may take only some of the photos at once: as many taps as it takes
        send, seen = button('send', r'^Send \d+ photos? to '); look('results', seen)
        if not send: say('missing', labels=['Send']); return
        before = len(page('share'))
        for k in range(3): # when a photo needs a copy first, the phone may want a second tap
            tap(send); time.sleep(1)
            if not until('share', 25, before): continue
            time.sleep(2); end = page('share-ended')
            if not (end and 'failed' in end[-1]['data']['why'] and end[-1]['ms'] > page('share')[-1]['ms']): break
            say('share failed', why=end[-1]['data']['why'][:80]); time.sleep(3); before = len(page('share')) # a person would tap again
        if not give(): break
        time.sleep(2); row = page('row'); say('row', says=row[-1]['data'] if row else None)
        if not row or 'left' not in row[-1]['data'][0]: break
    comes_back()
    log = adb('logcat', '-d').decode('utf-8', 'replace').split('\n'); keep = [l for l in log if re.search(r'(?i)chrom|cr_|System\.err|AndroidRuntime: +(FATAL|java|at|Caused|Process)|chooser|DEBUG  |share', l) and 'uiautomator' not in l]
    open(f'{OUT}/{RUN}.share.log', 'w', encoding='utf-8').write('\n'.join(keep[-400:]))
    look('after', things()); say('finished')


if __name__ == '__main__': main()
