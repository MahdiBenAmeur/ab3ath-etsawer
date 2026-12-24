#!/bin/bash
# Samples the memory of Safari's page and GPU processes once a second (physical footprint, the number iOS limits).
# On a real iPhone the page's GPU buffers count against the page too, so "both" is the one to compare with the limit
# (about 1.5 GB on older iPhones, 2 GB on newer ones).
RUN=$1; OUT=$2; T0=$(date +%s); PEAK=0
while true; do
  PIDS=$(ps -axo pid=,comm= | grep -E 'com.apple.WebKit.(WebContent|GPU)' | awk '{print $1}')
  if [ -n "$PIDS" ]; then
    ARGS=""; for p in $PIDS; do ARGS="$ARGS -p $p"; done
    sudo footprint --noCategories $ARGS 2>/dev/null | python3 -c '
import sys,re,json,time
web=gpu=0
for l in sys.stdin:
    m=re.search(r"(com\.apple\.WebKit\.\w+)(?:\.Development)? \[(\d+)\].*?Footprint: ([\d.]+) (\w+)", l)
    if not m: continue
    v=float(m.group(3))*{"B":1e-6,"KB":1e-3,"MB":1,"GB":1024}.get(m.group(4),0)
    if "GPU" in m.group(1): gpu=max(gpu,v)
    else: web=max(web,v)
print(json.dumps({"run":sys.argv[1],"kind":"mem","s":int(time.time())-int(sys.argv[2]),"web":round(web),"gpu":round(gpu),"both":round(web+gpu)}))' "$RUN" "$T0" >> "$OUT"
  fi
  sleep 1
done
