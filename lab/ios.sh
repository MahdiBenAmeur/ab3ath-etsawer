#!/bin/bash
# lab/ios.sh <iOS version> <device name> <target> <query> : opens the app in real Safari in an iPhone simulator, lets it drive itself, records it.
set -u
VER=$1; DEV=$2; TARGET=$3; QUERY=${4:-}; TAG=${5:-}
RUN="ios${VER}-$(echo "$DEV" | tr -d ' ()')-${TARGET}${TAG:+-$TAG}"
LOG=/tmp/lab/$RUN.jsonl; MEM=/tmp/lab/$RUN.mem.jsonl; mkdir -p /tmp/lab
RT=$(xcrun simctl list runtimes -j | jq -r --arg v "$VER" '[.runtimes[] | select(.identifier|contains("SimRuntime.iOS")) | select(.version==$v or (.version|startswith($v+".")))][0].identifier // empty')
DT=$(xcrun simctl list devicetypes -j | jq -r --arg d "$DEV" '[.devicetypes[] | select(.name==$d)][0].identifier // empty')
if [ -z "$RT" ] || [ -z "$DT" ]; then echo "::warning::no simulator for iOS $VER on $DEV (runtime '$RT', device '$DT')"; exit 0; fi
UDID=$(xcrun simctl create "$RUN" "$DT" "$RT") || { echo "::warning::iOS $VER does not run on $DEV"; exit 0; }
xcrun simctl boot "$UDID"; xcrun simctl bootstatus "$UDID" -b >/dev/null 2>&1
xcrun simctl keychain "$UDID" add-root-cert /tmp/lab-certs/ca.pem
node lab/server.mjs $LAB_ROOTS --photos "$LAB_PHOTOS" --port 8443 --cert /tmp/lab-certs/cert.pem --key /tmp/lab-certs/key.pem --log "$LOG" > /tmp/lab/$RUN.server.txt 2>&1 &
SRV=$!; sleep 1
bash lab/memwatch.sh "$RUN" "$MEM" & MW=$!
URL="https://localhost:8443/$TARGET/?lab=$RUN&$QUERY"
echo "== $RUN  $URL"
xcrun simctl openurl "$UDID" "$URL"
for i in $(seq 1 ${LAB_TIMEOUT:-360}); do
  sleep 1
  if grep -q '"kind":"done"' "$LOG" 2>/dev/null; then break; fi
  if [ $i -eq 25 ] || [ $i -eq 90 ] || [ $i -eq 200 ]; then xcrun simctl io "$UDID" screenshot "/tmp/lab/$RUN.$i.png" >/dev/null 2>&1; fi
  # Safari sometimes needs a second nudge right after the first boot
  if [ $i -eq 30 ] && ! grep -q '"kind":"page"' "$LOG" 2>/dev/null; then echo "no page yet, opening again"; xcrun simctl openurl "$UDID" "$URL"; fi
done
xcrun simctl io "$UDID" screenshot "/tmp/lab/$RUN.end.png" >/dev/null 2>&1
kill $MW $SRV 2>/dev/null; wait $MW $SRV 2>/dev/null
xcrun simctl shutdown "$UDID"; xcrun simctl delete "$UDID"
python3 lab/summary.py "$LOG" "$MEM" | tee -a "$GITHUB_STEP_SUMMARY"
