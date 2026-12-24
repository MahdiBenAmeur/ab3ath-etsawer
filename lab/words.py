"""lab/words.py: what the photo picker's buttons are called on an iPhone in another language. ab3ath names two of them in its tip.

Looks through the texts of every iOS this Mac can run for the files with the picker's format settings, and prints those words in
every language.
"""
import glob, json, os, plistlib, subprocess, sys
WANT = {'Most Compatible', 'Current', 'Automatic', 'Options', 'Format', 'Sort and Filter', 'Done', 'Full Size', 'Size'}
def load(path):
    try: return plistlib.load(open(path, 'rb'))
    except Exception:
        try: return json.loads(subprocess.run(['plutil', '-convert', 'json', '-o', '-', path], capture_output=True).stdout)
        except Exception: return {}
runtimes = json.loads(subprocess.run(['xcrun', 'simctl', 'list', 'runtimes', '-j'], capture_output=True, text=True).stdout)['runtimes']
for r in runtimes:
    if 'iOS' not in r['identifier'] or not r.get('isAvailable'): continue
    root = r.get('runtimeRoot') or os.path.join(r['bundlePath'], 'Contents/Resources/RuntimeRoot')
    print(f'== iOS {r["version"]} {root} {"" if os.path.isdir(root) else "IS NOT THERE"}')
    hits = subprocess.run(['grep', '-rlaE', 'Most Compatible|M.o.s.t. .C.o.m.p.a.t.i.b.l.e', os.path.join(root, 'System/Library'), os.path.join(root, 'Applications')], capture_output=True, text=True, env={**os.environ, 'LC_ALL': 'C'}).stdout.split('\n')
    for path in [h for h in hits if h]:
        print('  file', os.path.relpath(path, root), os.path.getsize(path))
        if path.endswith('.loctable'): tables = load(path)
        elif '/en.lproj/' in path: tables = {os.path.basename(os.path.dirname(p))[:-6]: load(p) for p in glob.glob(path.replace('/en.lproj/', '/*.lproj/'))}
        else: continue
        en = tables.get('en') or tables.get('en_US') or {}
        for key, v in en.items():
            if isinstance(v, str) and v in WANT: print('  ', key, json.dumps({lang: t.get(key) for lang, t in sorted(tables.items()) if isinstance(t, dict) and isinstance(t.get(key), str)}, ensure_ascii=False))
    sys.stdout.flush()
