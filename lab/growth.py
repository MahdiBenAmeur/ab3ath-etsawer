import json,glob,os,sys
for f in sorted(glob.glob(sys.argv[1]+'/**/*.mem.jsonl',recursive=True)):
    m=[]; a=b=None; r={}
    for l in open(f):
        try: m.append(json.loads(l))
        except Exception: pass
    for l in open(f.replace('.mem.jsonl','.jsonl'),encoding='utf-8'):
        try: x=json.loads(l)
        except Exception: continue
        if 'Scanning ' in str(x.get('data')) and a is None: a=x['t']/1000
        if x['kind']=='scanned': b=x['t']/1000; r=x['data']
    w=[x['web'] for x in m if a and b and a-2<=x['s']<=b+4 and x['web']]; q=max(1,len(w)//5)
    print(os.path.basename(f)[:-10].ljust(36),'most',max([x['both'] for x in m] or [0]),'| page in fifths',[max(w[i*q:(i+1)*q] or [0]) for i in range(5)],'|',r.get('photos'),'photos',r.get('perPhoto'),'ms each, bad',r.get('badPhotos'),'faces',r.get('faces'),'bodies',r.get('bodies'),r.get('main'))
