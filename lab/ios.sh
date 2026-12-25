#!/bin/bash
# lab/ios.sh <iOS version> <device name> <target> <query> : opens the app in real Safari in an iPhone simulator, lets it drive itself, records it.
set -u
VER=$1; DEV=$2; TARGET=$3; QUERY=${4:-}; TAG=${5:-}
RUN="ios${VER}-$(echo "$DEV" | tr -d ' ()')-${TARGET}${TAG:+-$TAG}"
LOG=/tmp/lab/$RUN.jsonl; MEM=/tmp/lab/$RUN.mem.jsonl; mkdir -p /tmp/lab
runtime() { xcrun simctl list runtimes -j | jq -r --arg v "$VER" --arg d "$DEV" '[.runtimes[] | select(.identifier|contains("SimRuntime.iOS")) | select(.version==$v or (.version|startswith($v+"."))) | select((.supportedDeviceTypes // []) | length == 0 or any(.name==$d))][0].identifier // empty'; } # (two can have the same version, one of them for a single iPhone model)
RT=$(runtime)
if [ -z "$RT" ]; then # an older iOS than this machine came with: Apple still has it
  echo "fetching iOS $VER"; df -h / | tail -1; T=$(date +%s)
  xcodebuild -downloadPlatform iOS -buildVersion "$VER" > "/tmp/lab/fetch-$VER.txt" 2>&1 || xcrun simctl runtime add "iOS $VER" >> "/tmp/lab/fetch-$VER.txt" 2>&1
  tr '\r' '\n' < "/tmp/lab/fetch-$VER.txt" | tail -2; echo "took $(( $(date +%s) - T )) s"; for i in $(seq 1 40); do RT=$(runtime); [ -n "$RT" ] && break; sleep 3; done
fi
# there, but not for this iPhone: take one that it has
other() { xcrun simctl list runtimes -j | jq -r --arg v "$VER" '[.runtimes[] | select(.identifier|contains("SimRuntime.iOS")) | select(.version==$v or (.version|startswith($v+"."))) | .identifier as $r | (.supportedDeviceTypes // [])[] | select(.name|startswith("iPhone")) | $r + " " + .name][0] // empty'; }
if [ -z "$RT" ]; then W=$(other); [ -n "$W" ] && { RT=${W%% *}; DEV=${W#* }; echo "iOS $VER is here for the $DEV only"; }; fi
DT=$(xcrun simctl list devicetypes -j | jq -r --arg d "$DEV" '[.devicetypes[] | select(.name==$d)][0].identifier // empty')
if [ -z "$RT" ] || [ -z "$DT" ]; then echo "::warning::no simulator for iOS $VER on $DEV (runtime '$RT', device '$DT')"; exit 0; fi
UDID=$(xcrun simctl create "$RUN" "$DT" "$RT") || { echo "::warning::iOS $VER does not run on $DEV"; exit 0; }
xcrun simctl boot "$UDID"; xcrun simctl bootstatus "$UDID" -b >/dev/null 2>&1
# a phone that has just been made is busy with itself for minutes; on an Intel Mac that alone can stop a page. Wait for it to calm down
CALM=60; [ "$(uname -m)" = x86_64 ] && CALM=300
for i in $(seq 0 5 $CALM); do L=$(sysctl -n vm.loadavg | awk '{print int($2)}'); [ "$L" -lt 5 ] && break; sleep 5; done; echo "calm after $i s, load $L"
node lab/server.mjs $LAB_ROOTS --photos "$LAB_PHOTOS" --http 8080 --log "$LOG" > /tmp/lab/$RUN.server.txt 2>&1 &
SRV=$!; sleep 1
bash lab/memwatch.sh "$RUN" "$MEM" & MW=$!
URL="http://localhost:8080/$TARGET/?lab=$RUN&$QUERY"; case "$TARGET" in enginetest) URL="http://localhost:8080/lab/gpu.html?lab=$RUN&$QUERY";; opentest) URL="http://localhost:8080/lab/open.html?lab=$RUN&$QUERY";; copytest) URL="http://localhost:8080/lab/copies.html?lab=$RUN&$QUERY";; smalltest) URL="http://localhost:8080/lab/small.html?lab=$RUN&$QUERY";; kerneltest) URL="http://localhost:8080/lab/kernel.html?lab=$RUN&$QUERY";; piecestest) URL="http://localhost:8080/lab/pieces.html?lab=$RUN&$QUERY";; esac
NUDGE=30; [ "$(uname -m)" = x86_64 ] && { NUDGE=170; URL="$URL&wait=560"; LAB_TIMEOUT=700; } # Intel Macs are slow: opening the page twice looks like a crash
echo "== $RUN  $URL"; touch /tmp/lab-start
show() { xcrun simctl openurl "$UDID" "$URL"; }
if [[ "$QUERY" == *inapp=1* ]]; then # not Safari: the browser inside another app
  [ -d /tmp/inapp/Debug-iphonesimulator/InApp.app ] || { bash lab/robot/project.sh; xcodebuild build -project /tmp/robot/Robot.xcodeproj -target InApp -sdk iphonesimulator -configuration Debug SYMROOT=/tmp/inapp OBJROOT=/tmp/inapp/o ONLY_ACTIVE_ARCH=NO > /tmp/lab/inapp-build.txt 2>&1 || grep -E "error" /tmp/lab/inapp-build.txt | head; }
  xcrun simctl install "$UDID" /tmp/inapp/Debug-iphonesimulator/InApp.app; show() { xcrun simctl launch --terminate-running-process "$UDID" lab.photos.InApp "$URL"; }
fi
show
for i in $(seq 1 ${LAB_TIMEOUT:-360}); do
  sleep 1
  if grep -q '"kind":"done"' "$LOG" 2>/dev/null; then break; fi
  if [ $i -eq 25 ] || [ $i -eq 90 ] || [ $i -eq 200 ]; then xcrun simctl io "$UDID" screenshot "/tmp/lab/$RUN.$i.png" >/dev/null 2>&1; fi
  # Safari sometimes needs a second nudge right after the first boot
  if [ $i -eq $NUDGE ] && ! grep -q '"kind":"page"' "$LOG" 2>/dev/null; then echo "no page yet, opening again"; show; fi
done
xcrun simctl io "$UDID" screenshot "/tmp/lab/$RUN.end.png" >/dev/null 2>&1
kill $MW $SRV 2>/dev/null; wait $MW $SRV 2>/dev/null
bash lab/crashes.sh "$RUN"
if ! grep -q '"kind":"done"' "$LOG" 2>/dev/null || grep -q '"kind":"RELOADED"' "$LOG" 2>/dev/null; then # why did the page die?
  timeout 150 xcrun simctl spawn "$UDID" log show --last 14m --style compact --predicate 'process == "MobileSafari" OR process BEGINSWITH "com.apple.WebKit"' 2>/dev/null | grep -iE "terminat|crash|jetsam|unresponsive|memory (limit|pressure|warning)|exceeded|killed" | tail -60 > "/tmp/lab/$RUN.why.txt"
fi
xcrun simctl shutdown "$UDID"; xcrun simctl delete "$UDID"
python3 lab/summary.py "$LOG" "$MEM" | tee -a "$GITHUB_STEP_SUMMARY"
