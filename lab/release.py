"""Sets the version of a release everywhere, and checks what is easy to forget: python lab/release.py <app folder> <number>"""
import os, re, sys
root, v = sys.argv[1], int(sys.argv[2])
read = lambda f: open(f'{root}/{f}', encoding='utf-8', newline='').read()
for path, pattern, count in (('app.js', r"(const BUILD = ')\d+", 1), ('app.js', r"(\.js\?v=)\d+", 2), ('index.html', r"(\?v=)\d+", 2), ('sw.js', r"(const V = ')\d+", 1)):
    s, n = re.subn(pattern, lambda m: m.group(1) + str(v), read(path))
    assert n == count, f'{path}: {pattern} found {n} times, expected {count}'
    open(f'{root}/{path}', 'w', encoding='utf-8', newline='').write(s)

# the sizes the scanner expects: a wrong one makes it throw away a good download
sizes = dict(re.findall(r"'([\w.]+)': (\d+)", re.search(r'MODEL_BYTES = \{(.*?)\}', read('engine/worker.js'), re.S).group(1)))
for name, size in sizes.items():
    real = os.path.getsize(f'{root}/models/{name}')
    assert real == int(size), f'engine/worker.js says {name} has {size} bytes, but it has {real}'
# every file of the app is saved on the phone when a new version arrives, or it does not open without a connection
shell = read('sw.js')
code = sorted(os.listdir(f'{root}/engine'))
for name in code: assert f"'engine/{name}'" in shell, f'sw.js does not save engine/{name}'
print('version', v, 'with', len(sizes), 'model files and', len(code), 'files in engine/')
