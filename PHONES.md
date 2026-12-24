# Phones

ab3ath has to work on every phone, and nobody should have to choose anything. This page says how it does that,
what was tested, and what went wrong before.

## How each phone scans

| Way | Phones | What runs |
|---|---|---|
| `gpu` | iPhones on iOS 27 or newer, Androids whose Chrome has WebGPU | one scanner on the graphics chip, accurate face model (ResNet-50), two helpers that open photos |
| `cpu` | iPhones on iOS 16.4 to 26, other Androids | up to four one-core scanners side by side, light face model |
| `cpu`, two scanners | iPhones on iOS 15 to 16.3, phones with 2 GB | the same, less memory |
| `safe` | any phone where the others failed | one scanner on another version of the runtime |

A phone that fails moves one step down by itself, keeps the photos already checked, and remembers it until its browser
is updated. Settings > "Try again" starts over at the top.

## What went wrong, and what was done

- **iOS 26, page closes a few seconds after the models load** (build 56 and older). Safari 26 spends gigabytes of memory
  compiling onnxruntime's GPU build ([WebKit bug 304810](https://bugs.webkit.org/show_bug.cgi?id=304810)). Since build 57
  no iPhone below iOS 27 gets that build. Likely, not proven: the simulators have no graphics chip, so they cannot show it.
- **iOS 26.2 froze for 60 seconds, iOS 18.5 reloaded the page** (build 57 only, seen in the simulators). One scanner on
  several cores does not start there. Build 58: one core on iPhones. Build 59: no scanner uses several cores any more;
  several one-core scanners do the same work faster.
- **iPhones before iOS 16.4** could not scan at all (no OffscreenCanvas; before 16.4 also no WebAssembly SIMD). Build 57.
- **Names were not saved in private tabs on iPhones** (they cannot store pictures in a database there). Build 57.

## Choosing photos on an iPhone

Safari hands the photos over only when every one of them is ready: it converts each HEIC photo to JPEG, one at a time, and
fetches photos that are only in iCloud first ([WebKit source](https://github.com/WebKit/WebKit/blob/main/Source/WebKit/UIProcess/ios/forms/WKFileUploadPanel.mm)).
No web page can change that. What helps: scanning starts with the first batch, and more photos can be added while it runs.

## How it is tested

- `lab/flow.py` (branch `device-lab`): uses the app like a person in Chromium and WebKit on a PC, and breaks it on purpose:
  the page dies mid-scan, a scanner hangs, fails, runs out of memory, one photo always kills it, wrong numbers from the
  graphics chip, no connection.
- The device lab (same branch, GitHub's machines): real Safari in iPhone simulators. They have no graphics chip and do not
  close a page that uses too much memory, so they cannot stand in for a real phone completely.

## Results

(see the log below; a table per version follows once the current round is done)

## Log

- 24 Dec 2026, round 1, iPhone 12 Pro simulator, 8 photos, half of them HEIC, everything on the CPU. Build 56: iOS 26.0,
  26.2, 26.4, 26.5, 27.2 fine. Build 57: iOS 26.5, 27.0, 27.2 fine; 26.2 froze 60 s and went on in `safe`; 18.5 closed the
  page once. Fixed in build 58 (one core) the same day.
