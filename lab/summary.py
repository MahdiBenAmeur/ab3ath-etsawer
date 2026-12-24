"""One readable block per run: what the browser supports, what happened, memory over time."""
import json, sys, os
def rows(p):
    out = []
    if p and os.path.exists(p):
        for l in open(p, encoding='utf-8'):
            try: out.append(json.loads(l))
            except Exception: pass
    return out
log = rows(sys.argv[1]); mem = rows(sys.argv[2] if len(sys.argv) > 2 else '')
name = os.path.basename(sys.argv[1]).replace('.jsonl', '')
print(f'\n### {name}\n```')
page = next((r for r in log if r['kind'] == 'page'), None)
if not page: print('THE PAGE NEVER REPORTED IN'); 
else:
    d = page['data']; print('browser :', d['ua'])
    print('features:', ' '.join(f'{k}={d.get(k)}' for k in ('isolated', 'gpu', 'jspi', 'simd', 'offscreen', 'cib', 'sab', 'cores', 'ram', 'share')))
seen = set()
for r in log:
    k = r['kind']; d = r.get('data')
    if k in ('alive', 'page', 'done', 'report', 'scanned'): continue
    s = f"{r.get('t', 0) / 1000:6.1f}s load{r.get('load')} {k}: {d if isinstance(d, str) else json.dumps(d)}"[:420]
    key = (k, str(d)[:160])
    if key in seen and k not in ('RELOADED', 'engine'): continue
    seen.add(key); print(s)
loads = max([r.get('load') or 0 for r in log] or [0])
sc = [r for r in log if r['kind'] == 'scanned']; dn = [r for r in log if r['kind'] == 'done']
if sc:
    d = sc[-1]['data']; e = d.get('engine') or {}
    print(f"SCANNED : {d.get('way')} ({e.get('runtime')}, {e.get('model')}, {e.get('lanes') or e.get('threads')} side by side) {d.get('photos')} photos, {d.get('badPhotos')} bad, {d.get('faces')} faces, {d.get('bodies')} bodies, {d.get('title')!r}, {d.get('scanMs')} ms = {d.get('perPhoto')} per photo")
rp = [r for r in log if r['kind'] == 'report']
if rp:
    for l in str(rp[-1]['data']).split('\n'):
        if l.startswith(('Per photo', 'Model download', 'Browser:')) or 'witching' in l or 'rror' in l: print('  ', l[:200])
last = [r for r in log if r['kind'] == 'alive']
if last and not dn: print('LAST SEEN:', last[-1]['data'])
died = sum(1 for r in log if r['kind'] == 'RELOADED')
print('RESULT  :', ('OK' if dn and dn[-1]['data'].get('ok') and not died else 'FAILED'), '| loads', loads, '| died', died, '|', dn[-1]['data'].get('why') if dn else 'never finished')
if mem:
    pk = max(mem, key=lambda r: r['both']); print(f"MEMORY  : peak {pk['both']} MB (page {pk['web']}, gpu {pk['gpu']}) at {pk['s']} s; page alone peaked at {max(r['web'] for r in mem)} MB")
    step = max(1, len(mem) // 40); print('  over time (page+gpu MB):', ' '.join(str(max(x['both'] for x in mem[i:i + step])) for i in range(0, len(mem), step)))
print('```')
