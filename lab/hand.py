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
        out.append({'text': d.get('text', ''), 'desc': d.get('desc', ''), 'id': d.get('id', ''), 'cls': d.get('class', '').split('.')[-1], 'pkg': d.get('package', ''), 'x': b[0], 'y': b[1], 'w': b[2] - b[0], 'h': b[3] - b[1]})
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


def pick():
    """Picks photos, whatever this Android opens for it."""
    chosen, before, start, tried = False, len(page('picked')), time.time(), set()
    while time.time() - start < 150:
        seen = things(); who = activity(); W = max((t['x'] + t['w'] for t in seen), default=1080)
        if len(page('picked')) > before: return True
        ask = named(seen, r'^(While using the app|WHILE USING THE APP|Only this time|Allow all|ALLOW|Allow|Got it|GOT IT)$')
        if ask: look('question', seen); tap(ask[0], 'a question'); time.sleep(2); continue
        cells = [t for t in seen if 0.15 * W < t['w'] < 0.55 * W and 0.6 < t['w'] / max(1, t['h']) < 1.7 and t['y'] > 150 and not re.search(r'(?i)camera|browse|gallery|special', t['id'] + t['desc'] + t['text'])
                 and (re.search(r'(?i)thumbnail|bitmap|icon_thumb', t['id']) or re.search(r'(?i)^(photo|image|picture)|taken|\.jpg|IMG_', t['desc'] + ' ' + t['text']))]
        places = []
        for c in sorted(cells, key=lambda t: (t['y'] // 40, t['x'])):
            if not any(abs(c['x'] - p['x']) < 40 and abs(c['y'] - p['y']) < 40 for p in places): places.append(c)
        if places and not chosen:
            look('picker', seen); say('picker', screen=who, cells=len(places), first=places[0]['desc'] or places[0]['id'])
            files = 'documentsui' in who
            for i, c in enumerate(places[:N]):
                x, y = str(c['x'] + c['w'] // 2), str(c['y'] + c['h'] // 2)
                if files and i == 0: adb('shell', 'input', 'swipe', x, y, x, y, '900')
                else: adb('shell', 'input', 'tap', x, y)
                time.sleep(0.25)
            chosen = True; time.sleep(1.5); seen = things(); look('chosen', seen); say('chosen', chosen=min(N, len(places)), cells=len(places))
        if chosen:
            add = [t for t in named(seen, r'(?i)^(add|done|select|open|choose|ok)\b') if t['cls'] in ('Button', 'TextView', 'View')]
            if add:
                b = add[-1]; ahead = int(adb('shell', 'date', '+%s%3N').strip() or 0) - int(time.time() * 1000)
                say('add', label=b['text'] or b['desc'], ahead=ahead); at = time.time()
                adb('shell', 'input', 'tap', str(b['x'] + b['w'] // 2), str(b['y'] + b['h'] // 2))
                came = until('picked', 90, before); say('back', seconds=round(time.time() - at, 2), got=came)
                if not came: look('nothing-came', things())
                return came
        way = [t for t in named(seen, r'(?i)^(photos|files|gallery|media picker|photos & videos|browse|documents)$') if t['pkg'] not in ('com.android.chrome', 'org.chromium.chrome') or 'ChooserActivity' in who]
        new = [t for t in way if (t['text'] or t['desc']) not in tried]
        if new and not places: look('which', seen); tried.add(new[0]['text'] or new[0]['desc']); tap(new[0], 'which app'); time.sleep(2.5); continue
        time.sleep(1)
    look('no-picker', things()); say('no photos', screen=activity()); return False


def main():
    say('run', name='app')
    if not until('ready', 150): look('not-ready', things()); say('no page'); return
    b, seen = button('pick', r'^Choose photos$'); look('home', seen)
    if not b: say('no button', labels=['Choose photos']); return
    tap(b); time.sleep(3)
    if not pick(): return
    say('scanned', came=until('scanned', 240)); time.sleep(2)
    send, seen = button('send', r'^Send \d+ photos? to '); look('results', seen)
    if not send: say('missing', labels=['Send']); return
    for k in range(3): # when a photo needs a copy first, the phone may want a second tap
        tap(send); time.sleep(1)
        if until('share', 25): break
    time.sleep(6); seen = things(); look('sheet', seen)
    log = adb('logcat', '-d').decode('utf-8', 'replace').split('\n'); keep = [l for l in log if re.search(r'(?i)chrom|cr_|System\.err|AndroidRuntime: +(FATAL|java|at|Caused|Process)|chooser|DEBUG  |share', l) and 'uiautomator' not in l]
    open(f'{OUT}/{RUN}.share.log', 'w', encoding='utf-8').write('\n'.join(keep[-400:]))
    say('sheet', screen=activity(), says=[t['text'] for t in seen if t['text']][:14])
    adb('shell', 'input', 'keyevent', '4'); time.sleep(3); look('after', things()); say('finished')


if __name__ == '__main__': main()
