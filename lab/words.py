"""lab/words.py: what the photo picker's settings are called on an iPhone in every language, and what the phone's own Settings say
about them. ab3ath names two of the picker's buttons in its tip. Reads the texts of every iOS this Mac can run."""
import glob, json, os, plistlib, re, subprocess, sys
WORDS = ('PICKER_TOOLBAR_OPTIONS_BUTTON_ACCESSIBILITY_LABEL', 'PICKER_OPTIONS_VIEW_SECTION_FORMAT_CURRENT', 'PHOTOS_PICKER_OPTIONS_FORMAT_CURRENT', 'PHOTOS_PICKER_OPTIONS_CELL_TITLE')
def load(path):
    try: return plistlib.load(open(path, 'rb'))
    except Exception:
        try: return json.loads(subprocess.run(['plutil', '-convert', 'json', '-o', '-', path], capture_output=True).stdout)
        except Exception: return {}
runtimes = json.loads(subprocess.run(['xcrun', 'simctl', 'list', 'runtimes', '-j'], capture_output=True, text=True).stdout)['runtimes']
for r in runtimes:
    if 'iOS' not in r['identifier'] or not r.get('isAvailable'): continue
    root = r.get('runtimeRoot') or os.path.join(r['bundlePath'], 'Contents/Resources/RuntimeRoot')
    print(f'== iOS {r["version"]} {"" if os.path.isdir(root) else root + " IS NOT THERE"}')
    for name in ('PhotosUICore', 'PhotosUIPrivate', 'PhotosUI', 'Preferences', 'PhotosUIFoundation'):
        for where in ('PrivateFrameworks', 'Frameworks'):
            at = f'{root}/System/Library/{where}/{name}.framework'
            tables = [(p, load(p)) for p in glob.glob(at + '/*.loctable')]
            for p in glob.glob(at + '/en.lproj/*.strings'): tables.append((p, {os.path.basename(os.path.dirname(x))[:-6]: load(x) for x in glob.glob(p.replace('/en.lproj/', '/*.lproj/'))}))
            for path, t in tables:
                en = t.get('en') or t.get('en_US') or {}
                keys = [k for k, v in en.items() if re.search(r'PICKER_OPTIONS|PHOTOS_PICKER|PICKER_TOOLBAR.*OPTIONS', k) and isinstance(v, str)]
                if keys: print('  file', os.path.relpath(path, root))
                for k in sorted(keys):
                    print('  ', k, '|', en[k], '|', (t.get('fr') or {}).get(k), '|', (t.get('ar') or {}).get(k))
                    if k in WORDS: print('   ALL', k, json.dumps({lang: d.get(k) for lang, d in sorted(t.items()) if isinstance(d, dict) and isinstance(d.get(k), str)}, ensure_ascii=False))
    sys.stdout.flush()
