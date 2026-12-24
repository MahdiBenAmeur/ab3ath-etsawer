"""lab/words.py: what the photo picker's buttons are called on an iPhone in another language. ab3ath names two of them in its tip.

Looks through the texts of every iOS this Mac can run for the file that has the picker's format settings, and prints those words
in every language.
"""
import json, os, plistlib, subprocess, sys
WANT = {'Most Compatible', 'Current', 'Automatic', 'Options', 'Format', 'Sort and Filter', 'Done', 'More'}
runtimes = json.loads(subprocess.run(['xcrun', 'simctl', 'list', 'runtimes', '-j'], capture_output=True, text=True).stdout)['runtimes']
for r in runtimes:
    if 'iOS' not in r['identifier'] or not r.get('isAvailable'): continue
    root, found = r.get('runtimeRoot') or os.path.join(r['bundlePath'], 'Contents/Resources/RuntimeRoot'), []
    for folder, _, files in os.walk(os.path.join(root, 'System/Library')):
        for f in files:
            if not f.endswith('.loctable'): continue
            try: table = plistlib.load(open(os.path.join(folder, f), 'rb'))
            except Exception: continue
            en = table.get('en') or {}
            values = {v for v in en.values() if isinstance(v, str)}
            if 'Most Compatible' in values and 'Current' in values: found.append((os.path.relpath(os.path.join(folder, f), root), table))
    print(f'== iOS {r["version"]}: {len(found)} files')
    for path, table in found:
        print(path)
        for key, v in table['en'].items():
            if not isinstance(v, str) or v not in WANT: continue
            print('  ', key, json.dumps({lang: t.get(key) for lang, t in sorted(table.items()) if isinstance(t, dict) and isinstance(t.get(key), str)}, ensure_ascii=False))
    sys.stdout.flush()
