# ab3ath etsawer

Test build of a web app: pick the photos from an outing, it finds who is in them,
and you send each friend their photos on WhatsApp.

Everything runs on the phone. Photos are never uploaded anywhere.

## What this test checks

1. Selecting many photos at once from the iPhone photo picker.
2. Finding and grouping faces in the browser, and how long it takes.
3. Remembering named friends between visits (saved on the phone).
4. Sharing one friend's photos to WhatsApp through the share sheet, and how many go through in one share.

The "Test report" section at the bottom of the page collects the numbers.

## How it works

- Face detection and matching: [@vladmandic/face-api](https://github.com/vladmandic/face-api) (SSD MobileNet + 128-number face fingerprints), loaded from jsDelivr.
- Grouping: faces closer than the "strictness" value are treated as the same person. Two faces in the same photo are never merged.
- Saved people: names and face fingerprints in IndexedDB on the phone.
- Sending: the Web Share API with files only (WhatsApp drops photos when text is attached).

Static files only, hosted on GitHub Pages. No server.
