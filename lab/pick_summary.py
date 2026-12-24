"""One line per pick: how long the page waited after the check mark, and what it got."""
import json, sys, os
def rows(p): return [json.loads(l) for l in open(p, encoding='utf-8') if l.strip().startswith('{')] if os.path.exists(p) else []
page, robot = rows(sys.argv[1]), rows(sys.argv[2]); print(f"\n### {os.path.basename(sys.argv[1]).replace('.jsonl', '')}\n```")
first = next((r for r in page if r['kind'] == 'page'), None); print(first['data']['ua'] if first else 'THE PAGE NEVER REPORTED IN')
picks = [r for r in page if r['kind'] == 'picked']; run = '?'
for r in robot:
    if r['kind'] == 'run': run = r['name']; until = next((x['ms'] for x in robot if x['kind'] == 'run' and x['ms'] > r['ms']), 1e15)
    elif r['kind'] in ('missing', 'no photos', 'no add button', 'no options button', 'no page', 'no button', 'no menu'): print(f"{run:18} {r['kind']} {r.get('labels', '')}")
    elif r['kind'] in ('ready', 'scanned', 'sheet', 'shared', 'picker', 'back', 'friend', 'row', 'comes back', 'saved'): print(f"{run:18} {r['kind']}: {({k: v for k, v in r.items() if k not in ('kind', 'ms')})}"[:400])
    elif r['kind'] == 'way': print(f"{run:18} settings behind the {r['way']}: {r['there']}")
    elif r['kind'] == 'chosen': print(f"{run:18} chose {r['chosen']} of {r['cells']} on screen")
    elif r['kind'] == 'add':
        p = next((x for x in picks if r['ms'] - 5000 <= x['data']['at'] < until), None)
        if not p: print(f"{run:18} pressed {r['label']!r}: nothing came"); continue
        d, kinds = p['data'], {}
        for f in d['files']: k = f[1] + ' .' + f[0].split('.')[-1]; kinds[k] = kinds.get(k, 0) + 1
        when = sorted(f[3] for f in d['files']); wait = d['at'] - r['ms']
        print(f"{run:18} pressed {r['label']!r}: {d['n']} photos after {wait / 1000:.1f} s = {wait / d['n']:.0f} ms each | {kinds}, {sum(f[2] for f in d['files']) // d['n'] // 1000} KB each | file times span {(when[-1] - when[0]) / 1000:.1f} s, first {(when[0] - r['ms']) / 1000:.1f} s after the press")
for r in page:
    if r['kind'] == 'opened': print('opened', json.dumps(r['data']))
for r in page: # the real app (hand=1)
    if r['kind'] in ('share', 'shared', 'share-ended', 'copies', 'page-error', 'unhandled', 'tapped', 'note') or (r['kind'] == 'scanned'): d = dict(r['data']) if isinstance(r['data'], dict) else r['data']; isinstance(d, dict) and d.pop('engine', None); print(r['kind'], json.dumps(d, ensure_ascii=False)[:420])
ev = [(r['ms'], r['data']) for r in page if r['kind'] == 'event']; print('page events:', ' '.join(f"{e}" for _, e in ev)[:600]); print('```')
