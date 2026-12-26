"""memory.py <folder>: the most memory every phone took. ALARM above 1 GB: a real iPhone closes the page at about 1.5."""
import json,glob,sys,os
for f in sorted(glob.glob(sys.argv[1]+'/**/*.mem.jsonl',recursive=True)):
    m=[]
    for l in open(f,encoding='utf-8'):
        try: m.append(json.loads(l))
        except Exception: pass
    m=[x for x in m if 'both' in x]
    if not m: print('MEMORY',os.path.basename(f)[:-10],'not measured'); continue
    b=max(x['both'] for x in m); print('MEMORY',os.path.basename(f)[:-10].ljust(42),'most',b,'MB, page',max(x['web'] for x in m),'graphics',max(x['gpu'] for x in m),'| samples',len(m),'ALARM' if b>1000 else '')
