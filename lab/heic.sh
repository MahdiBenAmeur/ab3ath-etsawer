#!/bin/bash
# lab/heic.sh <photos folder> : photos the way iPhones keep them. Only a Mac can write HEIC, so this runs there.
cd "$1" || exit 1
for f in jpg/*.jpg; do sips -s format heic -s formatOptions 80 "$f" --out "${f%.jpg}.heic" > /dev/null; done
mkdir -p heic
for f in o1 o3 o6 p3 grey 24mp 24mp-turned 48mp small; do sips -s format heic -s formatOptions 60 "odd/$f.jpg" --out "heic/$f.heic" > /dev/null; done
for i in 00 01 02 03 04 05 06 07; do sips -s format heic -s formatOptions 60 "library/$i.jpg" --out "heic/night$i.heic" > /dev/null; done
ls -la heic
