#!/bin/bash
# lab/mac.sh <target> <query> <tag> [pw:VERSION] : the same in Safari on the Mac itself, which has a graphics chip when the iPhone simulators have none.
# pw:1.57.0 = in the WebKit of that Playwright version instead (the engine of an older Safari).
set -u
TARGET=$1; QUERY=${2:-}; TAG=${3:-}; PW=${4:-}
V=$(defaults read /Applications/Safari.app/Contents/Info CFBundleShortVersionString)
if [ -n "$PW" ]; then
  D=/tmp/pw-${PW#pw:}; mkdir -p "$D"; ( cd "$D" && npm init -y > /dev/null 2>&1 && npm i "playwright@${PW#pw:}" > /dev/null 2>&1 && npx playwright install webkit 2>&1 | tail -2 )
  V="$(node -e "const b=require('$D/node_modules/playwright-core/browsers.json').browsers.find(b=>b.name==='webkit');console.log(b.browserVersion)")-playwright"
fi
RUN="mac-safari${V}-${TARGET}${TAG:+-$TAG}"; LOG=/tmp/lab/$RUN.jsonl; MEM=/tmp/lab/$RUN.mem.jsonl; mkdir -p /tmp/lab
osascript -e 'quit app "Safari"' >/dev/null 2>&1; sleep 1; pkill -9 -x Safari; pkill -9 -f com.apple.WebKit; sleep 1
for d in -g com.apple.WebKit.GPU com.apple.Safari; do defaults write $d WebKitAllowWebGPUOnVMs -bool YES; done # WebKit keeps graphics off in virtual machines otherwise
rm -rf ~/Library/Containers/com.apple.Safari/Data/Library/WebKit ~/Library/Containers/com.apple.Safari/Data/Library/Caches ~/Library/Safari/LastSession.plist 2>/dev/null
node lab/server.mjs $LAB_ROOTS --photos "$LAB_PHOTOS" --http 8080 --log "$LOG" > /tmp/lab/$RUN.server.txt 2>&1 & SRV=$!; sleep 1
bash lab/memwatch.sh "$RUN" "$MEM" & MW=$!
URL="http://localhost:8080/$TARGET/?lab=$RUN&$QUERY"; case "$TARGET" in enginetest) URL="http://localhost:8080/lab/gpu.html?lab=$RUN&$QUERY";; opentest) URL="http://localhost:8080/lab/open.html?lab=$RUN&$QUERY";; copytest) URL="http://localhost:8080/lab/copies.html?lab=$RUN&$QUERY";; esac; echo "== $RUN  $URL"
touch /tmp/lab-start
if [ -n "$PW" ]; then node lab/pw.mjs "$D" "$URL" > "/tmp/lab/$RUN.browser.txt" 2>&1 & PWID=$!; else open -a Safari "$URL"; fi
for i in $(seq 1 ${LAB_TIMEOUT:-300}); do
  sleep 1; grep -q '"kind":"done"' "$LOG" 2>/dev/null && break
  if [ $i -eq 20 ] || [ $i -eq 90 ]; then screencapture -x "/tmp/lab/$RUN.$i.png" 2>/dev/null; fi
done
screencapture -x "/tmp/lab/$RUN.end.png" 2>/dev/null
kill $MW $SRV ${PWID:-} 2>/dev/null; wait $MW $SRV ${PWID:-} 2>/dev/null; [ -n "$PW" ] && cat "/tmp/lab/$RUN.browser.txt"
bash lab/crashes.sh "$RUN"
python3 lab/summary.py "$LOG" "$MEM" | tee -a "$GITHUB_STEP_SUMMARY"
