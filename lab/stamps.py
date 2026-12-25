"""stamps.py <out>: when does the time of change of a photo on the phone's disk change? Reads "T <now>" and "<seconds> <size> <file>" lines, over and over."""
import sys
was, now, out = {}, '', open(sys.argv[1], 'a', encoding='utf-8')
for l in sys.stdin:
    p = l.strip().split(' ')
    if p[0] == 'T': now = p[1]; continue
    if len(p) < 3: continue
    stamp, name = p[0] + ' ' + p[1], p[-1].split('/')[-1]
    if was.get(name) != stamp: print(now, name, was.get(name, '(first look)'), '->', stamp, file=out, flush=True); was[name] = stamp
