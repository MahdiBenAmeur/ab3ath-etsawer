#!/bin/bash
# lab/apk.sh <lab/inapp | lab/friend>: makes one of the small apps (one Java file) and installs it on the running Android.
set -e
HERE=$1; OUT=/tmp/apk-$(basename "$1"); rm -rf $OUT; mkdir -p $OUT/classes $OUT/dex
BT=$(ls -d "$ANDROID_HOME"/build-tools/* | sort -V | tail -1); JAR=$(ls -d "$ANDROID_HOME"/platforms/android-*/android.jar | sort -V | tail -1)
javac -nowarn -source 8 -target 8 -bootclasspath "$JAR" -d $OUT/classes "$HERE/Main.java" 2>&1 | grep -v "^warning\|^Note" || true
"$BT/d8" --lib "$JAR" --min-api 26 --output $OUT/dex $(find $OUT/classes -name '*.class')
"$BT/aapt2" link -o $OUT/a.apk -I "$JAR" --manifest "$HERE/AndroidManifest.xml" --min-sdk-version 26 --target-sdk-version 34
(cd $OUT/dex && zip -q ../a.apk classes.dex)
"$BT/zipalign" -f 4 $OUT/a.apk $OUT/b.apk
keytool -genkeypair -keystore $OUT/k.jks -storepass android -keypass android -alias lab -dname CN=lab -keyalg RSA -validity 30 2>/dev/null
"$BT/apksigner" sign --ks $OUT/k.jks --ks-pass pass:android $OUT/b.apk
adb install -r $OUT/b.apk 2>&1 | tail -1
