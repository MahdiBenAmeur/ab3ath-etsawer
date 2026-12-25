#!/bin/bash
# lab/heic.sh <photos folder> : photos the way iPhones keep them. Only a Mac can write HEIC, so this runs there.
cd "$1" || exit 1
for f in jpg/*.jpg; do sips -s format heic -s formatOptions 80 "$f" --out "${f%.jpg}.heic" > /dev/null; done
mkdir -p heic
# ext=iphone.heic: a photo that came straight out of an iPhone 13 Pro Max, with the small copy inside that no other program writes
git clone -q --depth 1 https://github.com/ianare/exif-samples /tmp/exif-samples; I=$(find /tmp/exif-samples -name 'iphone_13_pro_max.HEIC' | head -1); for i in $(seq 100 199); do cp "$I" "jpg/z$i.iphone.heic"; done
for f in o1 o3 o6 p3 grey 24mp 24mp-turned 48mp small; do sips -s format heic -s formatOptions 60 "odd/$f.jpg" --out "heic/$f.heic" > /dev/null; done
for i in 00 01 02 03 04 05 06 07; do sips -s format heic -s formatOptions 60 "library/$i.jpg" --out "heic/night$i.heic" > /dev/null; done
ls -la heic
# ext=night.jpg: 104 photos with people, the same 8 again and again
k=100; for r in $(seq 1 13); do for i in 00 01 02 03 04 05 06 07; do cp "jpg/$i.jpg" "jpg/y$k.night.jpg"; cp "jpg/$i.heic" "jpg/y$k.night.heic"; k=$((k + 1)); done; done
