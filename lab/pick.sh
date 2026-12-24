#!/bin/bash
# lab/pick.sh <iOS version> <device name> <heic|jpg> <how many> [target] : a robot picks photos in the iPhone's real photo picker and times it.
# With a target (next, live, gpu) it uses that version of the app from start to end, and sends one person their photos.
# lab/pick.sh <iOS version> <device name> share 30,31,45 : does the share sheet still show an app that takes 30 photos when there are more?
set -u
VER=$1; DEV=$2; KIND=$3; N=${4:-12}; TARGET=${5:-}
RUN="pick-ios${VER}-$(echo "$DEV" | tr -d ' ()')-$KIND${TARGET:+-$TARGET}"; LOG=/tmp/lab/$RUN.jsonl; mkdir -p /tmp/lab
runtime() { xcrun simctl list runtimes -j | jq -r --arg v "$VER" --arg d "$DEV" '[.runtimes[] | select(.identifier|contains("SimRuntime.iOS")) | select(.version==$v or (.version|startswith($v+"."))) | select((.supportedDeviceTypes // []) | length == 0 or any(.name==$d))][0].identifier // empty'; }
RT=$(runtime)
if [ -z "$RT" ]; then # an older iOS than this machine came with: Apple still has it
  echo "fetching iOS $VER"; xcodebuild -downloadPlatform iOS -buildVersion "$VER" > "/tmp/lab/fetch-$VER.txt" 2>&1; for i in $(seq 1 40); do RT=$(runtime); [ -n "$RT" ] && break; sleep 3; done
fi
other() { xcrun simctl list runtimes -j | jq -r --arg v "$VER" '[.runtimes[] | select(.identifier|contains("SimRuntime.iOS")) | select(.version==$v or (.version|startswith($v+"."))) | .identifier as $r | (.supportedDeviceTypes // [])[] | select(.name|startswith("iPhone")) | $r + " " + .name][0] // empty'; }
if [ -z "$RT" ]; then W=$(other); [ -n "$W" ] && { RT=${W%% *}; DEV=${W#* }; echo "iOS $VER is here for the $DEV only"; }; fi
DT=$(xcrun simctl list devicetypes -j | jq -r --arg d "$DEV" '[.devicetypes[] | select(.name==$d)][0].identifier // empty')
if [ -z "$RT" ] || [ -z "$DT" ]; then echo "::warning::no simulator for iOS $VER on $DEV (runtime '$RT', device '$DT')"; exit 0; fi
if [ ! -e /tmp/robot/ready ]; then # build the robot once
  T=$(date +%s); ( bash lab/robot/project.sh && cd /tmp/robot &&
    xcodebuild build-for-testing -project Robot.xcodeproj -scheme Robot -destination 'generic/platform=iOS Simulator' -derivedDataPath out > build.txt 2>&1 && touch ready ) || { grep -E "error|warning: |FAILED" /tmp/robot/build.txt | head -40; cp /tmp/robot/build.txt /tmp/lab/robot-build.txt; }
  echo "robot built in $(( $(date +%s) - T )) s"
fi
[ -e /tmp/robot/ready ] || exit 0
UDID=$(xcrun simctl create "$RUN" "$DT" "$RT") || { echo "::warning::iOS $VER does not run on $DEV"; exit 0; }
xcrun simctl boot "$UDID"; xcrun simctl bootstatus "$UDID" -b >/dev/null 2>&1
ls /tmp/lab-photos/library/*.heic > /dev/null 2>&1 || for f in /tmp/lab-photos/library/*.jpg; do sips -s format heic -s formatOptions 60 "$f" --out "${f%.jpg}.heic" > /dev/null; done
[ "$KIND" = share ] || { xcrun simctl addmedia "$UDID" /tmp/lab-photos/library/*."$KIND"; sleep 5; }
if [ "$KIND" = share ] || [ -n "$TARGET" ]; then # the app that gets the photos
  F=/tmp/friend/Debug-iphonesimulator/Friend.app
  [ -d $F ] || xcodebuild build -project /tmp/robot/Robot.xcodeproj -target Friend -sdk iphonesimulator -configuration Debug SYMROOT=/tmp/friend OBJROOT=/tmp/friend/o ONLY_ACTIVE_ARCH=NO > /tmp/lab/friend-build.txt 2>&1 || grep -E "error" /tmp/lab/friend-build.txt | head
  xcrun simctl install "$UDID" $F && echo "the friend is there"; xcrun simctl launch "$UDID" lab.photos.Friend > /dev/null; sleep 4; xcrun simctl terminate "$UDID" lab.photos.Friend; sleep 1
fi
node lab/server.mjs ${LAB_ROOTS:-} --photos /tmp/lab-photos/jpg --http 8080 --log "$LOG" > /tmp/lab/$RUN.server.txt 2>&1 &
SRV=$!; sleep 1
PAGE="http://localhost:8080/lab/pick.html?lab=$RUN"; [ -n "$TARGET" ] && PAGE="http://localhost:8080/$TARGET/?lab=$RUN&hand=1"
SHARE=""; [ "$KIND" = share ] && { SHARE=$N; N=0; PAGE="http://localhost:8080/lab/many.html?lab=$RUN"; }
xcrun simctl openurl "$UDID" "$PAGE"; sleep 8
echo "== $RUN"
ALLOWED=900; PICK_TIMEOUT=1200; [ "$(uname -m)" = x86_64 ] && { ALLOWED=1700; PICK_TIMEOUT=2300; } # Intel Macs are slow
TEST_RUNNER_APP=${TARGET:+1} TEST_RUNNER_SHARE=$SHARE TEST_RUNNER_ALLOWED=$ALLOWED TEST_RUNNER_OUT=/tmp/lab TEST_RUNNER_NAME=$RUN TEST_RUNNER_PAGE="$PAGE" TEST_RUNNER_PICK=$N xcodebuild test-without-building -xctestrun "$(ls /tmp/robot/out/Build/Products/*.xctestrun | head -1)" -destination "id=$UDID" -resultBundlePath "/tmp/$RUN.xcresult" > /tmp/lab/$RUN.xcodebuild.txt 2>&1 &
XB=$!; for i in $(seq 1 ${PICK_TIMEOUT:-900}); do
  kill -0 $XB 2>/dev/null || break
  [ -e "/tmp/lab/$RUN.kill" ] && { pkill -9 -f com.apple.WebKit.WebContent && echo "closed Safari's page"; rm -f "/tmp/lab/$RUN.kill"; } # the robot asked for it
  sleep 1
done; kill $XB 2>/dev/null; wait $XB 2>/dev/null
kill $SRV 2>/dev/null; wait $SRV 2>/dev/null
xcrun simctl shutdown "$UDID"; xcrun simctl delete "$UDID"
tail -c 1500 /tmp/lab/$RUN.xcodebuild.txt | tail -8
python3 lab/pick_summary.py "$LOG" "/tmp/lab/$RUN.robot.jsonl" | tee -a "$GITHUB_STEP_SUMMARY"
