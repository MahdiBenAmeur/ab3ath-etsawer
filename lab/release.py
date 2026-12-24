"""Sets the version of a release everywhere: python lab/release.py <app folder> <number>"""
import re, sys
root, v = sys.argv[1], int(sys.argv[2])
for path, pattern, count in (('app.js', r"(const BUILD = ')\d+", 1), ('app.js', r"(\.js\?v=)\d+", 2), ('index.html', r"(\?v=)\d+", 2), ('sw.js', r"(const V = ')\d+", 1)):
    p = f'{root}/{path}'; s = open(p, encoding='utf-8').read()
    s, n = re.subn(pattern, lambda m: m.group(1) + str(v), s)
    assert n == count, f'{path}: {pattern} found {n} times, expected {count}'
    open(p, 'w', encoding='utf-8', newline='\n').write(s)
print('version', v)
