#!/bin/bash
# lab/android.sh <API level> <memory MB> <runs>   runs: target|query|tag|browser;...   browser: chrome (the one that came with
# this Android, never updated), new (today's Chromium), a Chromium revision number (1465706 = version 138, the last for Android 8 and 9),
# firefox, or webview (the browser inside other apps, such as Instagram; webview-closed: an app that does not open other apps). Boots an Android phone, opens the app, lets it drive itself, records it.
set -u
API=$1; RAM=$2; RUNS=$3
export PATH=$ANDROID_HOME/cmdline-tools/latest/bin:$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$PATH
export ANDROID_AVD_HOME=$HOME/avd; mkdir -p "$ANDROID_AVD_HOME" /tmp/lab
IMG="system-images;android-$API;google_apis;x86_64"
yes | sdkmanager --install emulator "$IMG" > /tmp/lab/sdk.txt 2>&1 || { tail -5 /tmp/lab/sdk.txt; echo "::warning::no emulator image for Android API $API"; exit 0; }
echo no | avdmanager --silent create avd -n phone -k "$IMG" -d pixel_5 --force || exit 0
# Who draws the screen. Android 17 crashes over and over with the usual way, so there the others get a try until one shows a picture
WAYS=swiftshader_indirect; [ "${API%%.*}" -ge 37 ] && { WAYS="swangle_indirect lavapipe guest auto"; emulator -help-gpu 2>&1 | head -40; }
for G in $WAYS; do
  emulator -avd phone -no-window -gpu $G -no-snapshot -no-audio -no-boot-anim -camera-back none -camera-front none -memory "$RAM" -cores 4 > "/tmp/lab/emulator-$API-$G.txt" 2>&1 & EMU=$!
  timeout 120 adb wait-for-device
  for i in $(seq 1 100); do [ "$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ] && break; sleep 2; done
  if [ "$WAYS" = "$G" ]; then break; fi
  for i in $(seq 1 25); do [ "$(timeout 40 adb exec-out screencap -p 2>/dev/null | head -c 4 | xxd -p)" = 89504e47 ] && { SEEN=$G; break; }; sleep 3; done
  echo "Android $API drawn by $G: ${SEEN:-nothing to see}, $(adb shell getprop ro.hardware.egl | tr -d '\r') $(adb shell getprop ro.hardware.vulkan | tr -d '\r')"; [ -n "${SEEN:-}" ] && break
  adb logcat -b crash -d 2>/dev/null | tail -40 > "/tmp/lab/crash-$API-$G.txt"; adb emu kill > /dev/null 2>&1; sleep 6; kill -9 $EMU 2>/dev/null; sleep 2
done
[ "${API%%.*}" -ge 37 ] || adb root > /dev/null 2>&1; sleep 4; timeout 60 adb wait-for-device
for i in $(seq 1 90); do adb shell pm path android 2>/dev/null | grep -q package: && break; sleep 2; done # Android 17 says it has started long before it has
OS=$(adb shell getprop ro.build.version.release | tr -d '\r')
echo "Android $OS (API $API), $(adb shell cat /proc/meminfo | head -1 | tr -d '\r')"
adb shell settings put global hide_error_dialogs 1 || true # the simulator's own home screen hangs now and then, and its message lay over the page
adb shell settings put global window_animation_scale 0; adb shell settings put global transition_animation_scale 0
adb shell svc power stayon true; adb shell settings put system screen_off_timeout 1800000; adb shell wm dismiss-keyguard >/dev/null 2>&1; adb shell input keyevent 82

REV=$(echo "$RUNS" | grep -oE '\|[0-9]{7}(;|$)' | head -1 | tr -d '|;')
if [[ "$RUNS" == *"|new"* || -n "$REV" ]]; then
  N=${REV:-$(curl -s https://commondatastorage.googleapis.com/chromium-browser-snapshots/AndroidDesktop_x64/LAST_CHANGE)}
  curl -s -o /tmp/chromium.zip "https://commondatastorage.googleapis.com/chromium-browser-snapshots/AndroidDesktop_x64/$N/chrome-android-desktop.zip"
  unzip -l /tmp/chromium.zip 2>/dev/null | grep -i apk || curl -s "https://commondatastorage.googleapis.com/chromium-browser-snapshots/?prefix=AndroidDesktop_x64/$N/" | grep -o '<Key>[^<]*'
  mkdir -p /tmp/chromium && unzip -q -o /tmp/chromium.zip -d /tmp/chromium && APK=$(find /tmp/chromium -iname '*ChromePublic*.apk' | head -1) && adb install -r -g "$APK" 2>&1 | tail -1
fi
[[ "$RUNS" == *"|webview"* ]] && bash lab/apk.sh lab/inapp
[[ "$RUNS" == *hand=1* ]] && bash lab/apk.sh lab/friend # it gets the photos
if [[ "$RUNS" == *"|firefox"* ]]; then
  FF=$(curl -s https://product-details.mozilla.org/1.0/mobile_versions.json | jq -r .version)
  curl -s -o /tmp/firefox.apk "https://ftp.mozilla.org/pub/fenix/releases/$FF/android/fenix-$FF-android-x86_64/fenix-$FF.multi.android-x86_64.apk"; adb install -r -g /tmp/firefox.apk 2>&1 | tail -1
fi
shot() { [ "$BROWSER" = firefox ] || timeout 40 adb exec-out screencap -p > "$1"; } # (with Firefox open a screenshot freezes the whole emulator)
flags() { # what Chrome is started with
  echo "chrome --disable-fre --no-default-browser-check --no-first-run --disable-notifications $*" > /tmp/flags
  for f in chrome chromium; do adb push /tmp/flags /data/local/tmp/$f-command-line > /dev/null; adb shell chmod 644 /data/local/tmp/$f-command-line; done
}
flags

IFS=';' read -ra LIST <<< "$RUNS"
for r in "${LIST[@]}"; do
  IFS='|' read -r TARGET QUERY TAG WHICH <<< "$r"
  BROWSER=chrome; ON="-n com.android.chrome/com.google.android.apps.chrome.Main"; PKG=com.android.chrome
  case "${WHICH:-chrome}" in
    chrome) ;;
    webview) BROWSER=webview; PKG=lab.inapp; ON="-n $PKG/.Main --ez opens true";;
    webview-closed) BROWSER=webview; PKG=lab.inapp; ON="-n $PKG/.Main --ez opens false";;
    firefox) BROWSER=firefox; PKG=org.mozilla.firefox; ON="-n $PKG/org.mozilla.fenix.IntentReceiverActivity --ez performancetest true"; adb shell dumpsys battery unplug; adb shell dumpsys battery set usb 1;; # (no welcome screens)
    *) PKG=org.chromium.chrome; ON="-n $PKG/com.google.android.apps.chrome.Main";;
  esac
  V=$(adb shell dumpsys package $PKG | grep -m1 versionName | sed 's/.*=//' | tr -d '\r')
  [ -n "$V" ] && [ $BROWSER = webview ] && V=$(adb shell dumpsys webviewupdate | grep -m1 -oE 'Current WebView package.*' | grep -oE '[0-9]+\.[0-9.]+' | head -1)
  [ -z "$V" ] && { echo "::warning::Android $OS has no $PKG"; continue; }
  RUN="android${OS}-$BROWSER${V%%.*}-${TARGET}${TAG:+-$TAG}"; LOG=/tmp/lab/$RUN.jsonl; MEM=/tmp/lab/$RUN.mem.jsonl
  if [ "$TARGET" = trace ] || [ "$TARGET" = desk ]; then # what does this browser do, second by second? QUERY is the whole address. TAG: ...nosw, ...loose, ...noquic
    case "$TAG" in *noquic*) flags --disable-quic;; *) flags;; esac
    node -e 'process.exit(typeof WebSocket === "undefined" ? 1 : 0)' || { [ -d /tmp/ws ] || npm i --silent --prefix /tmp/ws ws > /dev/null 2>&1; export WS_FROM=/tmp/ws; }
    node lab/server.mjs $LAB_ROOTS --photos "$LAB_PHOTOS" --http 8080 > /tmp/lab/$RUN.server.txt 2>&1 & SRV=$!
    case "$TAG" in *nosw*) export NO_SW=1;; *) unset NO_SW;; esac; case "$TAG" in *loose*) export PAUSE=0;; *) export PAUSE=1;; esac
    if [ "$TARGET" = desk ]; then # the same version of Chrome on the computer (Playwright 1.53 comes with 138)
      npx -y playwright@1.53.0 install --with-deps chromium > /tmp/lab/desk.txt 2>&1; rm -rf /tmp/desk
      "$(ls -d ~/.cache/ms-playwright/chromium-*/chrome-linux/chrome | head -1)" --headless=new --no-sandbox --remote-debugging-port=9222 --user-data-dir=/tmp/desk about:blank > /dev/null 2>&1 & DESK=$!; sleep 4
    else
      adb shell pm clear $PKG > /dev/null; adb shell am set-debug-app --persistent $PKG; adb logcat -c; adb reverse tcp:8080 tcp:8080 > /dev/null
      adb shell "am start -a android.intent.action.VIEW -n $PKG/com.google.android.apps.chrome.Main -d 'http://localhost:8080/lab/nothing'" > /dev/null 2>&1; sleep 7
      adb forward tcp:9222 localabstract:chrome_devtools_remote > /dev/null
    fi
    timeout 170 node lab/cdp.mjs 9222 "$QUERY" 130 > "/tmp/lab/$RUN.trace.txt" 2>&1
    { echo "== $RUN"; grep -E "SCREEN|READY|SERVICE WORKER|silent|FAILED|STILL|ERROR| [+-] " "/tmp/lab/$RUN.trace.txt" | cut -c1-200 | head -60; } | tee -a "$GITHUB_STEP_SUMMARY"
    if [ "$TARGET" = desk ]; then kill $DESK; else adb logcat -d 2>/dev/null | grep -iE "chrom|serviceworker" | tail -200 > "/tmp/lab/$RUN.logcat.txt"; adb forward --remove tcp:9222 > /dev/null; fi
    kill $SRV; wait $SRV 2>/dev/null; continue
  fi
  node lab/server.mjs $LAB_ROOTS --photos "$LAB_PHOTOS" --http 8080 --log "$LOG" > /tmp/lab/$RUN.server.txt 2>&1 & SRV=$!
  adb shell pm clear $PKG > /dev/null; adb shell am set-debug-app --persistent $PKG
  adb shell pm grant $PKG android.permission.POST_NOTIFICATIONS > /dev/null 2>&1
  adb logcat -c; adb reverse tcp:8080 tcp:8080 > /dev/null
  URL="http://localhost:8080/$TARGET/?lab=$RUN&$QUERY"; case "$TARGET" in enginetest) URL="http://localhost:8080/lab/gpu.html?lab=$RUN&$QUERY";; opentest) URL="http://localhost:8080/lab/open.html?lab=$RUN&$QUERY";; stepstest) URL="http://localhost:8080/lab/steps.html?lab=$RUN&$QUERY";; kerneltest) URL="http://localhost:8080/lab/kernel.html?lab=$RUN&$QUERY";; canvastest) URL="http://localhost:8080/lab/oldcanvas.html?lab=$RUN&$QUERY";; piecestest) URL="http://localhost:8080/lab/pieces.html?lab=$RUN&$QUERY";; esac; echo "== $RUN  $URL"
  go() { adb shell "am start -a android.intent.action.VIEW $ON -d '$URL'" > /dev/null 2>&1; }
  HAND=""; if [[ "$QUERY" == *hand=1* ]]; then # a robot uses the app like a person: the photos must be in the phone's gallery
    [[ "$QUERY" == *fresh=1* ]] && { GALLERY=""; adb shell "rm -f /sdcard/DCIM/Camera/*.jpg"; } # photos written just now, every time
    if [ -z "${GALLERY:-}" ]; then
      adb shell settings put global animator_duration_scale 0; adb shell mkdir -p /sdcard/DCIM/Camera; k=0
      python3 -c "import PIL" 2>/dev/null || sudo apt-get install -y -q python3-pil > /dev/null; python3 lab/plain.py /tmp/plain 6
      if [[ "$QUERY" == *many=1* ]]; then # 104 photos of 4 MB, a whole night. small=1: 1600 pixels, like photos that came through WhatsApp
        rm -rf /tmp/night; mkdir /tmp/night; for r in $(seq 0 12); do for f in $(ls "$LAB_PHOTOS"/*.jpg | head -8); do cp "$f" /tmp/night/one; [[ "$QUERY" == *plain=1* ]] || python3 lab/preview.py /tmp/night/one; [[ "$QUERY" == *small=1* ]] || truncate -s 4M /tmp/night/one; [[ "$QUERY" == *small=1* ]] && python3 -c "from PIL import Image; im = Image.open('/tmp/night/one').convert('RGB'); im.thumbnail((1600, 1600)); im.save('/tmp/night/one', 'JPEG', quality=80)"; printf 'n%03d' $k >> /tmp/night/one; mv /tmp/night/one "$(printf '/tmp/night/IMG_20261220_%02d%02d10.jpg' $((k / 60 + 20)) $((k % 60)))"; k=$((k + 1)); done; done
        adb push /tmp/night/. /sdcard/DCIM/Camera/ 2>&1 | tail -1
        [ "${API%%.*}" -lt 30 ] && { adb shell 'for f in /sdcard/DCIM/Camera/*.jpg; do am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d "file://$f" > /dev/null 2>&1; done' < /dev/null; sleep 5 # before Android 11 the gallery has to be told about every photo
          echo "the gallery knows $(adb shell content query --uri content://media/external/images/media --projection _id < /dev/null | grep -c Row) photos"; }
      else for f in $(paste -d "\n" <(ls "$LAB_PHOTOS"/*.jpg | head -8) <(ls /tmp/plain/*.jpg)); do # the last ones come first in the phone's photo picker
        n=$(printf 'IMG_20261220_22%02d10.jpg' $k); cp "$f" /tmp/one.jpg; [[ "$QUERY" == *big=1* ]] && truncate -s 12M /tmp/one.jpg; adb push /tmp/one.jpg "/sdcard/DCIM/Camera/$n" > /dev/null; adb shell "am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d file:///sdcard/DCIM/Camera/$n" > /dev/null 2>&1; k=$((k + 1)); done; fi
      adb shell content call --uri content://media/ --method scan_volume --arg external_primary > /dev/null 2>&1; sleep 6; GALLERY=$k; echo "$k photos in the gallery"
      [[ "$QUERY" == *settle=1* ]] && { adb shell sync; sleep 45; adb shell sync; adb shell "grep -E 'Dirty|Writeback:' /proc/meminfo"; } # everything is on the disk, like photos of last night
    fi
    for p in READ_EXTERNAL_STORAGE READ_MEDIA_IMAGES READ_MEDIA_VISUAL_USER_SELECTED CAMERA; do adb shell pm grant $PKG android.permission.$p > /dev/null 2>&1; done
  fi
  STAMPS=""; [[ "$QUERY" == *stamps=1* ]] && { adb shell 'while :; do echo T $(date +%s); su 0 stat -c "%y %s %n" /data/media/0/DCIM/Camera/*.jpg 2>/dev/null || stat -c "%y %s %n" /sdcard/DCIM/Camera/*.jpg; sleep 2; done' < /dev/null 2>&1 | tr -d '\r' | python3 lab/stamps.py "/tmp/lab/$RUN.stamps.txt" & STAMPS=$!; }
  go; T0=$(date +%s)
  [[ "$QUERY" == *hand=1* ]] && { timeout 900 python3 lab/hand.py "$LOG" "$RUN" $([[ "$QUERY" == *many=1* ]] && echo 100 || echo 13) > "/tmp/lab/$RUN.hand.txt" 2>&1 & HAND=$!; LAB_TIMEOUT=920; } || LAB_TIMEOUT=300
  for i in $(seq 1 ${LAB_TIMEOUT:-300}); do
    sleep 1
    adb shell 'ps -A -o RSS,NAME 2>/dev/null || ps' 2>/dev/null | grep -E "$PKG|chrome" | python3 -c '
import sys,json,time
web=gpu=0
for l in sys.stdin:
    f=l.split()
    try: mb=int(f[0] if len(f)==2 else f[4])/1024
    except Exception: continue
    n=f[-1]
    if "privileged" in n: gpu=max(gpu,mb)
    elif "sandboxed" in n: web=max(web,mb)
print(json.dumps({"run":sys.argv[1],"kind":"mem","s":int(time.time())-int(sys.argv[2]),"web":round(web),"gpu":round(gpu),"both":round(web+gpu)}))' "$RUN" "$T0" >> "$MEM"
    grep -q '"kind":"done"' "$LOG" 2>/dev/null && break
    [ -n "$HAND" ] && ! kill -0 $HAND 2>/dev/null && break
    [[ "$QUERY" == *dump=1* ]] && [ $((i % 12)) -eq 0 ] && { P=$(adb shell 'ps -A -o RSS,PID,NAME' 2>/dev/null | grep sandboxed | sort -rn | head -1 | awk '{print $2}'); { echo "== $(( $(date +%s) - T0 )) s, process $P"; adb shell dumpsys meminfo $P 2>/dev/null | grep -E 'Native Heap|Ashmem|Other dev|mmap|Unknown|TOTAL|GL|EGL|Gfx' | head -20; } >> "/tmp/lab/$RUN.dump.txt"; }
    if [ $i -eq 20 ] || [ $i -eq 90 ]; then shot "/tmp/lab/$RUN.$i.png"; fi
    if [ $i -eq 25 ] && ! grep -q '"kind":"page"' "$LOG" 2>/dev/null; then echo "no page yet, opening again"; go; fi
  done
  shot "/tmp/lab/$RUN.end.png"
  [ -n "$STAMPS" ] && { adb shell pkill -f DCIM/Camera; kill $STAMPS 2>/dev/null; adb logcat -d 2>/dev/null | grep -iE "MediaProvider|FuseDaemon|photopicker|PickerSync" | tail -300 > "/tmp/lab/$RUN.media.txt"; }
  adb logcat -d 2>/dev/null | grep -iE "lowmemorykiller: (kill|reap)|am_kill|FATAL|Fatal signal|chromium.*(crash|error)|(Killing|Force stopping|Process|START u0|installP).*chrom|AndroidRuntime" | tail -60 > "/tmp/lab/$RUN.logcat.txt"
  if [ $BROWSER != chrome ]; then # it cannot share photos: does the button of the first screen bring people to a browser that can?
    URL="http://localhost:8080/$TARGET/"; go; sleep 15; shot "/tmp/lab/$RUN.button.png"
    adb shell uiautomator dump /sdcard/w.xml > /dev/null 2>&1; adb shell cat /sdcard/w.xml > "/tmp/lab/$RUN.button.xml"
    B=$(python3 - "/tmp/lab/$RUN.button.xml" <<'PY'
import re, sys
s = open(sys.argv[1], encoding='utf-8', errors='replace').read()
for node in re.findall(r'<node [^>]*>', s):
    if re.search(r'(text|content-desc)="Open in ', node):
        a = [int(v) for v in re.findall(r'\d+', re.search(r'bounds="([^"]*)"', node).group(1))]; print((a[0] + a[2]) // 2, (a[1] + a[3]) // 2); break
PY
)
    echo "button at: ${B:-not found}"; [ -n "$B" ] && adb shell input tap $B; sleep 12; shot "/tmp/lab/$RUN.after.png"
    echo "after the tap: $(adb shell dumpsys activity activities | grep -m1 -oE '(topResumedActivity|mResumedActivity|ResumedActivity).*' | tr -d '\r')" | tee -a "$GITHUB_STEP_SUMMARY" "/tmp/lab/$RUN.after.txt"
  fi
  kill $SRV; wait $SRV 2>/dev/null
  if [ -n "$HAND" ]; then tail -30 "/tmp/lab/$RUN.hand.txt" | cut -c1-260; python3 lab/pick_summary.py "$LOG" "/tmp/lab/$RUN.robot.jsonl" | tee -a "$GITHUB_STEP_SUMMARY"; continue; fi
  python3 lab/summary.py "$LOG" "$MEM" | tee -a "$GITHUB_STEP_SUMMARY"
  [ -s "/tmp/lab/$RUN.logcat.txt" ] && head -8 "/tmp/lab/$RUN.logcat.txt"
done
adb emu kill > /dev/null 2>&1; true
