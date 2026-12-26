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

## Choosing photos on an iPhone

Safari hands the photos over only when every one of them is ready. It fetches photos that are only in iCloud first, and
it converts each HEIC photo to JPEG, one at a time ([WebKit source](https://github.com/WebKit/WebKit/blob/main/Source/WebKit/UIProcess/ios/forms/WKFileUploadPanel.mm),
[WebKit bug 254616](https://bugs.webkit.org/show_bug.cgi?id=254616)). Nothing is told to the page meanwhile, and no web page
can change it: the switch for it is an internal one of Safari. What helps:

- Scanning starts with the first batch, and more photos can be added while it runs.
- The person can switch the converting off in the photo picker. iOS 26 and 27: `•••` at the bottom left, Options, Format:
  Current. iOS 18: the button with two switches at the bottom right (it has no word on it), Format: Current. iOS 17: Options
  at the bottom left, Format: Current. "Make choosing photos much faster" on the first screen shows the taps of that iPhone, in the words of its
  language, until the first unconverted photo arrives. Build 63.
  Once is enough: the iPhone remembers it, also after Safari was closed.
  Since build 67 the scan of 20 photos or more says it too, once: "Long wait? Make it much faster next time". (Whether Safari
  converted a photo cannot be seen: it keeps the date it was taken, and a JPEG is a JPEG.)
- ab3ath reads HEIC as it is, and makes full-size JPEG copies for sending in the background, those of the
  person on the screen first, because not every phone can open HEIC.

Measured by a robot that taps through the real picker (simulators on a busy machine, 6 HEIC photos of 24 megapixels, from
the check mark until the page has them):

| | Converted (what everybody gets at first) | Current |
|---|---|---|
| iOS 27.2 | 1.1 s per photo | 0.5 s |
| iOS 26.5 | 1.0 to 1.1 s per photo | 0.5 to 0.7 s |
| iOS 18.6 | 0.8 to 1.2 s per photo | 0.5 to 0.7 s |

On a real iPhone with iOS 27.2 it did far more: about 100 photos took 8 seconds with "Current" and 30 seconds
without (timed by hand, once each way). Its owner did not find the `•••` at first, so since build 62 the first screen says where it is.

The rest of the wait is Safari copying the photos one after another, which no web page can speed up. What a web page can do is
to ask for it only once:

## Choosing photos on Android

Nothing is converted there. 100 photos of 4 MB were in the app 1.0 to 2.1 seconds after "Done", on Android 13 to 16 with 2, 3
and 4 GB of memory (18 runs in emulators, Chromium 162). Reading them all for ab3ath's own copy took another 9 to 20 seconds,
while the scan was running already.

## When the phone closes the page

Phones close pages without asking when another app needs the memory, most often while their person is in WhatsApp. Before
build 62 every photo had to be chosen again, with the whole wait for Safari. Now `engine/keep.js` keeps the photos, what was
found in them, their JPEG copies and what was named, hidden and sent in the browser's private folder on the phone (OPFS).

- In the same tab, ab3ath goes on by itself, also in the middle of a scan. After three closed pages in a row it asks first.
- In a new tab, or as the app on the Home Screen, it goes on by itself within an hour if somebody still has to get photos.
  Later than that, the first screen offers it: "Your 52 photos are still here."
- "Start over", new photos, or 24 hours delete it. If nobody comes back, Chrome 122 and newer empty that folder themselves
  after a day (it is a [storage bucket](https://developer.mozilla.org/docs/Web/API/StorageBucketManager/open) with an end
  date), and Safari does after [seven days of use without a visit](https://webkit.org/tracking-prevention/).
- Checked in real Chromiums: page killed, then the whole browser killed, on Android 11, 13, 14 and 16. Everything was back 1 to 3
  seconds after opening ab3ath again (once after 30), with "Sent" where it belongs, and could be sent again. Chrome 109 and
  older on Android came back empty.
- Checked in Safari on iOS 27.2 (simulator): Safari closed, opened again, all 8 photos and faces were back, and the share sheet
  took 5 of them (31 MB) from the phone's own copy. Killing only the page left that Safari on a white screen before it asked
  for ab3ath at all.
- The same on an iPhone 12 Pro with iOS 26.2 (page killed: back after 6 seconds; Safari closed: 12), an iPhone 12 Pro with
  iOS 17.5 (6 and 10) and an iPhone 16 with iOS 18.6 (8 and 13). All simulators.
- Private tabs in Safari have no such folder, and a full phone has no room. Then ab3ath works as before.

## Browsers that cannot send

Handing photos to WhatsApp needs a browser that can share files. Firefox on Android cannot, and neither can the browsers
inside other apps on Android (the page that opens from a link in Instagram, for example). They say so on the first
screen, and the button opens a browser that can. Sorting the photos works in them anyway.

## What went wrong, and what was done

- **iOS 26, page closes a few seconds after the models load** (build 56 and older). Safari 26 spends gigabytes of memory
  compiling onnxruntime's GPU build ([WebKit bug 304810](https://bugs.webkit.org/show_bug.cgi?id=304810)). Since build 57
  no iPhone below iOS 27 gets that build. Likely, not proven: the simulators have no graphics chip, so they cannot show it.
- **iOS 26.2 froze for 60 seconds, iOS 18.5 reloaded the page** (build 57 only, seen in the simulators). One scanner on
  several cores does not start there. Build 58: one core on iPhones. Build 60: no scanner uses several cores any more;
  several one-core scanners do the same work faster.
- **iPhones before iOS 16.4** could not scan at all (no OffscreenCanvas; before 16.4 also no WebAssembly SIMD). Build 57.
- **Names were not saved in private tabs on iPhones** (they cannot store pictures in a database there). Build 57.
- **Photos of 24 and 48 megapixels** took a second each to open and hundreds of megabytes. Build 60 opens them at the
  size the scanner needs.
- **HEIC photos were refused** (Safari has read them since iOS 17). Build 60 reads them.
- **Bad wifi**: a download that broke started from zero, and a file that never came left a dead page. Build 60 goes on
  where it stopped, waits while there is no connection, and opens itself again.
- **A minute of waiting on Android 8 and 9** at the first visit: one file from the code library's network came only
  after 60 seconds (in the emulators). Build 60 asks for it at the very start, and from a second network after 8 seconds.
- **Safari 27 on macOS 26 cannot save pictures** (every way to turn a canvas into a JPEG gives nothing). Build 60 brings
  its own JPEG writer for browsers like that.
- **The phone closed the page while the person was in WhatsApp**: the scanner now gives its memory back whenever the
  app is in the background. Build 60.
- **On Android, Send failed for everybody with more than 10 photos.** Chrome and its relatives refuse to hand over more
  than 10 files at once and only say "Permission denied"
  ([source](https://github.com/chromium/chromium/blob/main/components/browser_ui/webshare/android/java/src/org/chromium/components/browser_ui/webshare/ShareServiceImpl.java)).
  Build 60 sends 10 per tap there, says how many are left, and the next tap goes on with those. A robot sent everything to
  a small app that opens every photo it gets: all of them arrive in two taps on Android 8 to 15; build 58 sent nothing.
- **On Android, Send failed for good when the photos were big.** Chrome also refuses more than 50 MB at once
  ([navigator_share.cc](https://github.com/chromium/chromium/blob/main/third_party/blink/renderer/modules/webshare/navigator_share.cc)),
  while its `canShare` says yes. Build 63 answered "Sharing did not work. Try again." every time to seven photos of 12 MB.
  Build 64 counts the megabytes too: four go, then three. One photo over 50 MB cannot be sent from there at all; it goes last and ab3ath says so.
- **On Android 14, photos became unreadable a few seconds after they were chosen.** Android 13 and newer show chosen photos to
  the browser through a virtual folder. When the phone forgets an entry of it (little memory, busy), the entry comes back with
  the current time as its time of change, although nothing changed on the disk (watched there every 2 seconds), and Chrome then
  refuses to read that photo for good (`ERR_UPLOAD_FILE_CHANGED`). In the app: "The source image could not be decoded" during
  the scan, or "Share failed" on every tap, because one such photo stops the whole share. With 12 photos of 12 MB, build 64 got
  everything sent in 5 of 11 runs. How old the photos are makes no difference.
  Build 65 goes on with its own copy of every photo (`engine/keep.js`), read at once: 8 of 10 runs perfect, in the others 2 and
  5 photos were gone within a second. Build 67 opens every photo within milliseconds and holds it open until it is read: a file
  that is open is not forgotten. The first form of it held 40 photos at a time: 12 of 12 runs with 12 photos were perfect, but of
  100 photos 53 and 34 got no copy on Android 14. So all of them are held now. An open photo costs 2 MB of memory, and these
  share one limit with the photos that are read already. 100 photos changed one second after they were chosen, in Chromium on a
  PC with a slowed down disk: 58 were kept before, 100 now, for 180 MB more memory during those seconds.
- **On iPhones, WhatsApp takes 30 photos from another app** ([WhatsApp](https://faq.whatsapp.com/425247423114725)), and an
  iPhone does not list an app that takes fewer photos than there are. Build 61 sends 30 per tap there. Its copies also stay
  below 16 MB, WhatsApp's limit for one photo.
- **Chrome's bar "Add to Home screen" lay on the Send button** (older Chromes). Build 61 keeps it away, and the tip on the
  first screen offers the same with one tap.
- **The big words on the first screen were larger on phones than in the tests**, and pushed the explanation behind the
  button: phones measure the height with their browser bars folded away. Build 61.
- **Chrome 91 says that a person cancelled** when they pick an app under "More" in its share list, although the photos
  arrive. Build 62 counts them as sent when the person was away in another app.
- **A closed page meant choosing every photo again.** Build 62 keeps them, see above.
- **Chrome before 105 and Safari before 15.4** showed tiny words on the first screen and an invisible "Sent" next to people who
  had their photos: these browsers do not know `svh` and `:has()`. Seen on Android 12 with Chrome 91. Build 63.
- **Chrome older than 91** cannot run the scanner. It says that the browser needs an update.

- **iOS 16 and 17: the first photo of a scanner could take up to 52 seconds**, and the count stood still. Safari sets up a scanner's
  link to the graphics process at its first picture and blocks the scanner meanwhile. Build 75 has every scanner open a tiny picture
  while the models are still coming. Perhaps this is the iPhone 12 Pro that got stuck after the models were loaded; not proven.

## How it is tested

- `lab/flow.py` (branch `device-lab`): uses the app like a person in Chromium and WebKit on a PC, and breaks it on purpose:
  the page dies mid-scan, a scanner hangs, fails, runs out of memory, one photo always kills it, wrong numbers from the
  graphics chip, no connection, files that never come, a browser that cannot save or send pictures.
- The device lab (same branch, GitHub's machines): real Safari in iPhone simulators, Chrome, Chromium and Firefox in
  Android emulators, Safari with a real graphics chip on a Mac, and a robot that picks photos in the iPhone's real
  photo picker. Simulators have no graphics chip and do not close a page that uses too much memory, so they cannot
  stand in for a real phone completely.

## Results

24 December 2026. "Fine" means: 8 or 16 test photos went in, all of them were scanned, the page never closed, and the
photos were ready to send. The times are those of simulators and emulators without a graphics chip, on busy machines: they
say whether it works, not how fast a real phone is.

| iPhone (simulator) | Build | Result |
|---|---|---|
| iOS 16.4, iPhone 12 Pro | 60, 69, 75 | fine (HEIC cannot be read before iOS 17, but the photo picker there always converts) |
| iOS 17.5, iPhone 12 Pro | 58, 60, 66, 68, 75, 76 | fine, also with 100 photos; before that fine in six runs, one of them from the photo picker to the share sheet; in an earlier one Safari closed the page once and ab3ath went on by itself with two scanners |
| iOS 18.5, iPhone 16 | 60 | the copies for sending are right (scanning was last run with build 57, see the log) |
| iOS 18.6, iPhone SE (3rd generation) | 60 | fine |
| iOS 18.6, iPhone 16 | 66, 68, 75, 76 | fine, also with 100 photos, HEIC, from the photo picker to the share sheet |
| iOS 26.0, iPhone 16 | 60 | fine, HEIC |
| iOS 26.2, iPhone 17 | 60 | fine |
| iOS 26.2, iPhone 12 Pro | 63 | fine, and everything back after a closed page |
| iOS 26.4, iPhone 12 Pro and 17 | 60 | fine, HEIC |
| iOS 26.5, iPhone 12 Pro and 17 | 60, 66 | fine, HEIC, on the 17 from the photo picker to the share sheet |
| iOS 27.0, iPhone 12 Pro | 57 | fine |
| iOS 27.2, iPhone 17 | 60 | fine, HEIC |
| Safari 27.2 on a Mac, with a real graphics chip | 60 | fine, 0.6 s per photo |

| Android (emulator) | Browser | Result with build 60 |
|---|---|---|
| 8.0, 9 | Chrome 138, the last one for them | fine, from the photo picker to photos that open in another app |
| 10, also with 2 GB of memory | Chromium 162 | the same |
| 11 | Chromium 162 | the same |
| 12 | Chrome 91, Chromium 162 | fine, up to the share sheet |
| 13, with 3 GB of memory | Chrome 109, Chromium 162 | fine, from the photo picker to photos that open in another app |
| 12 | Chrome 91 | the photos arrive, but Chrome reported them as cancelled; fixed in build 62 |
| 14 | Chromium 162 | the same |
| 14 | Chrome 113 (from 2023) | sorts the photos, but this Chrome closes itself when photos are handed to another app; its own fault, an update helps |
| 14 | Firefox 162 | sorts the photos, cannot send them, says so |
| 15 | Chrome 124, Chromium 162 | the same as 13 |
| 16 | Chrome 133, Chromium 162 | fine, up to the share sheet |
| 7 to 11 with the Chrome they came with (69 to 83) | | too old, says that the browser needs an update |

Builds 75 to 86 with 100 photos, picked and sent by a robot: fine on Android 8 and 9 (Chrome 138), 10 with 2 GB, 11 and 14 (Chromium
162), 12 (Chrome 91 and Chromium 162), 13 (109), 15 (124) and 16 (133). Build 76 with 100 photos on iOS 26.2, 26.5 and 27.2: fine.

Not tested: iOS 15 (Apple does not offer its simulator any more), a real iPhone on iOS 26, and build 66's graphics engine on the chip of a real phone. Android 17's emulator gives no result.

## Log

All on 24 December 2026.

- Rounds 1 and 2, iPhone 12 Pro simulator, 8 photos, half of them HEIC, everything on the CPU. Build 56: iOS 26.0, 26.2,
  26.4, 26.5, 27.2 fine. Build 57: iOS 26.5, 27.0, 27.2 fine; 26.2 froze 60 s and went on in `safe`; 18.5 closed the page
  once. Fixed in build 58 (one core) the same day. One, two and four scanners compared: 294, 450 and 677 MB.
- Rounds 3 to 8, first Androids, older iPhones, and Safari with a graphics chip.
- Rounds 9 to 12, the full-size JPEG copies of HEIC photos. Safari 27 on a Mac cannot save pictures, so ab3ath writes them.
- Rounds 13 and 14, the start: the minute of waiting on Android 8 and 9 is gone (70 s became 6 s).
- Rounds 15 to 20, robots that use the real photo pickers, and the browsers inside other apps. On iPhones a page inside
  another app scans and makes its copies as in Safari (iOS 18.6 and 26.5).
- Round 21, more than 10 photos for one person, sent to an app that opens them: Android 8 to 15. Build 60 on iOS 27.1,
  8 photos: fine, 759 MB at most. The real picker on iOS 27.2: 1.09 s per photo converted, 0.47 s with "Current".
- Round 22, Android 12 (Chrome 91) and 16 the same; iOS 18.6 from the real picker to the share sheet, 6 HEIC photos saved.
- Round 23, build 62, pages and browsers killed on purpose, see "When the phone closes the page".
- Rounds 24 and 25, the new graphics engine (a later build) on iOS 18.6, 26.1 and 27.2 and on Android 8, 9, 12, 14 and 16: all scan, on the CPU,
  as these have no graphics chip. The share that failed by itself on Android 14 turned up here, and with it the 50 MB limit.
- Rounds 26 to 28 and 31, photos of 12 MB on Android 11 and 13 to 16: this is how the 50 MB limit and the changing photos were
  found. 11, 13, 15 and 16 were fine with build 64 already, 14 was not.
- Rounds 29 and 30, from the real photo picker to a closed Safari on iOS 18.6 (iPhone 16) and 17.5 (iPhone 12 Pro): all there.
- Rounds 30 and 32, iOS 26.5 (iPhone 17) from the real photo picker to a closed Safari: all there. iOS 17.5 on an iPhone 12 Pro
  needs 1.1 s per photo where iOS 18.6 on an iPhone 16 needs 1.0 s (the same machine, graphics engine build).
- Round 33, build 65 with photos of 12 MB: Android 14 (8 runs, see above), 15 (2 runs, perfect), 16 (the robot ticked 3 photos: sent).
- Round 34, Android 16 with a robot that counts what it ticked: 3 runs with 11 to 13 photos of 12 MB, perfect.
- Round 35, the time stamps on the phone's disk: they never change, only what Android tells the browser does.
- Round 36, build 66 on a Mac with Safari 27.2, against build 65: ready in 2.4 s instead of 11.5, 0.17 s per photo instead of
  0.37, 519 MB of memory instead of 1,206, the same 72 faces.
- Round 37, build 67 with 12 photos of 12 MB on Android 13, 14 and 15: 12 of 12 runs perfect.
- Round 38, 100 photos of 4 MB, the first form of build 67: Android 13 perfect, Android 14 lost 53 and 34 of them (see above),
  on Android 16 the robot ticked only 48 and 30: all kept.
- Round 39, 100 photos, all held open: 5 of 5 runs perfect with 4 GB on Android 13, 14 and 15. With 3 GB, 27 lost in both runs:
  phones with little memory had a lower limit, enough for 73.
- Round 40, the same limit for all, the final build 67: 8 of 8 runs perfect, Android 14 with 2, 3 and 4 GB and Android 16. The
  most memory Chrome's page and graphics needed was 0.7 to 1.3 GB, as before.
- Round 41, build 67 with the Chrome that came with the phone, 100 photos: Chrome 124 on Android 15 and 133 on Android 16, 4 of 4
  runs perfect, in the app after 1.1 to 1.4 s. 13 photos on Android 12: fine with Chrome 91 (too old to keep the night when the
  page is closed) and Chromium 162. The run in which Android 16 with Chrome 133 once got no photos was the robot's fault: it had
  ticked none.
- Round 42, build 67 with Chrome 109 (Android 13) and 113 (Android 14), 100 photos: in the app after 0.7 to 1.0 s and all scanned,
  but no copies of our own, so nothing came back after the page was closed. These Chromes write only views of bytes to the disk
  (`put` in `engine/keep.js`). Fixed for 68 and shown on the PC (`oldwrite` in `lab/flow.py`).
- Round 43, previews: until a photo is scanned its tile shows the small picture the camera put into the file, pale. 100 photos, build
  67 against the new one: 96 of them can be seen after 119 and 7 s (Android 13), 117 and 6 s (14), 185 and 12 s (14 with 3 GB),
  85 and 7 s (16). 8 of 8 runs lost nothing. The test photos were given such previews (`lab/preview.py`). Of 90 pictures from real
  cameras 54 have one (`lab/previews.mjs`), the others stay grey until they are scanned.
- An iPhone's original (HEIC) has a small copy inside. `engine/small.js` makes a file of its own out of it. Of 8 sample files only
  the one from an iPhone 13 Pro Max had one, and Apple's decoder opened it, the right way round. Not in 68, see round 46.
- Round 44, all previews read at once instead of six at a time: worse for the first one, 6 to 7 s instead of about 1, because the
  copying reads the photos at the same time and they wait behind it. So on Android the copying now hands over how each photo begins.
  Android 14 with 3 GB and 16: 100 photos in the app after 1.8 and 1.4 s, none lost, all 100 back after the page and the browser
  were closed. Chrome 109 and 113 showed only grey tiles in their own photo screen, so nothing could be chosen: no result.
- "Page crashed" in `lab/flow.py` can be a time limit around it: cutting off the live version gives the same words.
- Rounds 45 and 47, the final build 68, 100 photos: 6 of 6 phones got all of them in 0.8 to 1.7 s and lost none, and all copies were
  on disk after 10 to 28 s. With previews 96 can be seen after 7 s (Android 13), 5 s (14 with 3 GB), 4 s (16) and 3 s (Chrome 124 on
  15). Chrome 109 and 113 keep the photos now. All 100 came back after the page and the browser were closed, also with 109 and 124
  (113 closes itself when it shares, so that was not tried there). On the PC 251 of 251 and 166 of 166 checks passed.
- Seen in these rounds, build 67 too: Chromes from 109 to 133 say 8 people where Chromium 162 says 9 (100 photos instead of 87 and
  13), and 36 to 38 groups instead of 14. Which one is right is not known yet: the test night is 8 photos, 13 times each. They open a
  photo whole and shrink it roughly, 162 has it opened small. On the PC, shrinking it better (`imageSmoothingQuality`) changed
  nothing for the 144 hand-named faces of `party` and `walk2`, so it was left as it is.
- Round 46, iPhone originals with their small copy shown at once, Safari 26.5, 24 photos, in turns: 20 of them can be seen after 1.6
  to 2.8 s instead of 7.0 to 7.7, but the scan took 9.0, 9.2 and 11.8 s instead of 7.6, 8.5 and 9.0. Left out of 68, kept in the
  branch `iphone-previews`. On Android the scan takes as long as before (round 43: 86, 119, 121, 190 s before, 83, 122, 120, 188 s after).
- Round 49, who those people are (`who=1` in the address makes `lab/autotest.js` save everybody's face): nobody is made one with
  somebody else. The ninth person, an older man seen in profile, has a group of his own in Chrome 124 as well, with 12 photos instead
  of 13, and is then not in the main list. The first woman gets 12 or 13 photos more in which no face is seen, only a blue flight
  suit like several people there wear. The faces from Chrome 124 have jagged edges, those from 162 do not.
- Round 48, 100 iPhone originals in Safari on a simulated iPhone 12 Pro (17.5) and 16 (18.6): starts and scans all of them, 4 of 4
  runs, 0.65 GB with the page left open for eight minutes. With the small copies shown, 96 can be seen after 1.0 s (17.5) and 3.1 s
  (18.6, 30.5 s without); the scan on 18.6 took 34.7 s instead of 31.2. (One run looked as if it never ended: a line of the log was
  lost on its way. Lines are now sent again.)
- Round 50, photos shrunk with `imageSmoothingQuality = 'medium'` (build 69), 100 photos, in turns with build 68 on the same phone:
  the faces have no jagged edges any more, 37, 36 and 37 groups became 25, 25 and 26, and the scan takes as long (Chrome 124: 81.2
  and 80.1 s before, 81.8 and 83.4 s after; Chrome 133: 52.1 and 51.2 s). The 13 photos without a face that went to the first woman
  are gone with Chrome 133, with 124 she still gets them.
- Round 48, iOS 26.5, 100 originals, how much each step of the small copies costs: nothing that can be measured. Scan without them 35.0
  and 43.2 s, only taking them out 44.4 and 48.5, opening them as well 33.7 and 51.2, showing them 38.9 and 36.8. 96 photos can be
  seen after 5.3 and 2.7 s instead of 33.7 and 42.3, memory 0.64 to 0.75 GB in all of them. So they are in build 70. (With 24 photos
  in round 46 it had looked like 1 s more.)
- Round 51, Safari on iOS 17.5 and 18.6: jagged faces as well, and `drawImage` does not help, because `createImageBitmap` does the
  shrinking there (`resizeWidth`, usually of low quality).
- Round 53, build 69 with the small copies: iOS 16.4 on an iPhone 12 Pro scans 24 photos and finds everybody. iOS 15.5: "not available
  for download", on both kinds of Mac.
- `lab/flow.py` for build 70: the connection of the PC failed in the middle, and all checks that download failed with it. Again on
  a good one: all passed. WebKit lets go of letters when the PC is short of memory (build 66 too), so the check asks for them now.
- Round 52, Safari on iOS 18.6, 100 photos, `resizeQuality` in turns: with 'medium' the edges are smooth and the man who is out of
  focus is found in 61 photos instead of 49 (Android: 61 to 64), everybody else as before. 'high' changes nothing. Scan 79.7 and
  68.6 s before, 84.6 and 73.4 with 'medium', 74.3 and 72.5 with 'high'. Build 70 has 'medium'. One more run never opened the page:
  Safari in a phone that had just been made stayed on its own first screen.
- Round 54, build 70 as it is live, 100 photos, iOS 26.5 and 18.6: fine. 100 originals (an empty kitchen, so nobody is found) can be
  seen after 5.1 and 2.7 s; 100 JPEGs with people are scanned in 75.5 and 75.6 s, the same 26 groups on both.
- Looked at and left alone: GitHub already sends the models compressed (the 44 MB one as 34). Scanning before that one is here would
  mean two starts of the graphics chip, and no simulator or emulator has one to test that with.
- A download that breaks off goes on where it stopped. GitHub keeps a compressed copy too: a browser that says it takes those gets a
  piece out of the middle of it, or "416" near the end. Chrome then only says "failed", and the page said "No connection" for ever,
  up to build 70. Build 71 looks at the answer, and asks for the whole file when the server is there but refuses the rest (test `squeezed` in
  `lab/flow.py`: up to 10 s instead of never). Chromium 153 and WebKit 26.6 on a PC ask for plain bytes, so they were never stuck.
- Round 55, which kind of answer real phone browsers take for the rest of a file: Safari on iOS 16.4, 17.5, 18.6 and 26.5, Firefox 162 and Chrome
  83, 109, 113 and 133 ask for plain bytes. Only Chrome 69 (Android 9) does not, and it is too old for the app. So this was no reason
  why somebody's phone got stuck; build 71 is a safety net. The first try asked for the whole file after any two failures. A Mac that
  froze for half a minute showed what that costs on bad wifi, the biggest file twice, so it now needs to be sure (test `gone`).
- Round 56, build 71 with a download that breaks off: iOS 17.5 and 26.5, Android 13 (Chrome 109), 14 and 15 (Firefox 162) and 16
  (Chrome 133) all start and find everybody. iOS 26.5 with 100 photos: the same 26 groups, 97 s on a slow Mac (every step slower, also
  those that did not change; 75.5 s in round 54). On the PC 255 of 255 and 169 of 169 checks. The tests fetch the runtime from the
  internet once and keep it in memory, so a bad connection of the PC no longer fails them. A screenshot while Firefox is open
  freezes the emulator, so there are none.
- Rounds 57 and 58, a try that did not help: the small pictures of a photo take 0.4 to 0.6 s in Safari without a graphics chip, on a
  PC in Chrome 0.01. Saved all at once instead of one by one they were much faster in a page of their own, but not in the app: 100
  photos on iOS 18.6 took 57.5, 67.5 and 65.1 s before and 60.7, 79.6 and 81.3 s with it. The saving waits for a free core, and
  the other scanners use that time. So it was dropped: with all cores busy only less calculating makes a scan faster.
  iOS 26.5 says the same: 98.2, 102.1 and 115.3 s before, 82.3, 130.6 and 93.0 s with it.
- Round 59, other ways to calculate faster without a graphics chip, none of them worth it. The outfit model is a third of the scan and
  nine tenths of it are 1 x 1 convolutions. With whole numbers (int8) it is 45 to 55% slower in the browser. onnxruntime-web 1.20 and
  1.23 are as fast as 1.18. A loop of our own does 16 to 18 thousand million sums a second in Safari on an Apple chip, the library 12 to
  16 (`lab/kernel.html`); Safari 17.5 and 18.6 do not have the newer instructions (relaxed SIMD) that help Chrome.
- Smaller pictures for the outfit model, 192 x 96 instead of 256 x 128, would save about 15% of a scan without a graphics chip. 13 sets
  of one evening each, 823 people with the face hidden, is the same person the most alike by outfit (`lab/fiteval.py`)? 657 now, 654
  with 192 x 96, 653 with 224 x 112, 611 with 160 x 80. In the seven harder sets 202 become 191, and all outfits look a little
  less alike, so the limits in `engine/group.js` would have to move as well. Left as it is: finding everybody matters more.
- Round 60, version 71 with 100 photos on phones it had not seen. iOS 18.5, 18.6 (iPhone SE), 26.2 and 27.2: all scanned, the same 452 faces
  and 9 people, 68, 71, 100 and 80 s. Android 11, 12 and 16 with 3 GB, by hand from the gallery to a friend: all right, and everything back
  after the browser was closed. iOS 26.0 cannot be had from Apple any more.
- Version 73: a first download that takes longer than 4 s is kept on the phone, one megabyte at a time (`?piece=` in the models' cache), and the
  next visit goes on from there. Until now a page closed halfway through the 44 MB face model started over. Fast downloads write no pieces.
  Its first two forms saved the face model as an empty file, never live: the scanner takes the memory as soon as it has the file, and the
  saving waited for something first. The test `badwifi` found it in Chrome, `lab/pieces.html` in Safari 17.5, which takes its copy only when
  the saving starts. So: start saving at once, tidy up afterwards.
- Round 61, `lab/pieces.html` (the page is closed after 2 MB and opened again): goes on at 2 MB on iOS 17.5 and 18.6, Android 9, 13 and 16.
  100 photos by hand on Android 8, 9 and 10 (2 GB): in the app after 1.4, 2.5 and 3.8 s, scanned, sent, and back after a closed page.
  (Before Android 11 the gallery has to be told about photos that a test puts there.)
- Round 63, the final build 73: goes on at 2 MB and saves the whole file on iOS 17.5 (3 of 3), 18.6 (2 of 2), Android 9, 13 and 16. A broken
  connection on the three Androids and 100 photos on iOS 17.5 and on Android 13 (Chrome 109, by hand, in the app after 0.8 s): fine.
- Rounds 64 and 65, version 74: somebody without a visible face is compared only with outfits whose face was seen, not with the ones
  added the same way before. `lab/hidden.mjs` hides 3 of 10 faces and all faces of 1 person in 7, 24 times over. 29 nights, each
  counted once: photos for the wrong person 479 -> 427, for the right one 3553 -> 3529. Nearly all of it is one birthday; without it
  the change is small. PC 262 of 262 and 176 of 176. Phones, 100 photos, in turns with 73: Chrome 109 and 124 give the same people and
  the same numbers of photos as 73, Chrome 133 and iOS 18.6 (iPhone 16) are fine as well.
- The first woman still gets 100 photos instead of 87 with Chrome 109 and 124. The test night is 8 photos 13 times over, so it is ONE
  mistake close to the limit, counted 13 times, not 13 mistakes. A stricter limit (`margin` 0.07 to 0.12) was measured: better for the
  birthday, but on the other nights it loses about as many right photos as it is worth, so it stays at 0.06.
- Version 73 on the real site: opens and is ready on Android 9 (Chrome 138); on the PC both engines open it, scan and send. Android 16
  gave no result, the lab lost its connection to the browser.
- The PC's own connection was nearly gone for hours, and tests hung because each run fetched the runtime anew. `lab/library.server.py` now
  fetches it once, however long it takes, and keeps it in memory for all runs (`LIB=http://127.0.0.1:8790`).
- Still open: Chrome 109 and 124 give the first woman 12 or 13 photos of somebody else in a similar blue suit, seen without a face.
- Round 66, version 74 on the real site, first visit: opens and is ready on Android 15 after 21.4 s and on Android 16 after 22.5 s.
- Round 67, build 75, first form: photos without a small picture of their own (WhatsApp, screenshots, about 4 in 10 camera photos) are
  opened small by the page, so they are seen before they are scanned. PC, 100 such photos, models 15 s late, all 100 seen: Chrome
  31.4 -> 5.1 s, WebKit 68.6 -> 12.9 s. Phones, first picture, one run each: Android 13 6.3 -> 2.8 s, Android 16 6.4 -> 3.5 s,
  iOS 18.6 4.0 -> 1.6 s, iOS 17.5 5.8 -> 0.9 s, Android 10 with 2 GB 42.8 -> 46.4 s (no gain). On iOS 17.5 the scan stood still for about
  50 s at 3 of 100: one photo took 52 s to open.
- Round 68, the page now waits its turn when it opens a photo. Android 13 and 15, live -> 75, first picture: 9.8 -> 4.0 s and
  4.6 -> 1.9 s, same people. iOS 17.5 six times, longest time to open one photo: live 0.4 and 43.0 s, 75 33.5, 9.1, 6.1 and 25.2 s. So the
  stop is NOT new in 75, the live version has it too. It hits one of the first photos (number 1 to 13). Looking back: 5.4 s in round 51
  (17.5) and three times about 11 s in round 53 (16.4). No run on iOS 18 or newer has it. Cause not known yet; it may be what happened
  on the iPhone 12 Pro that got stuck after the models were loaded, but the iOS version of that phone is not known.
- Then: in Safari a scanner waits at most 3 s, and only once, for another one that is opening a photo. PC, one of two scanners stuck for
  25 s, 21 photos: 47 -> 34 s. Build 75 passes 273 of 273 in Chrome and 185 of 185 in WebKit.
- Round 69, tried and dropped (branch `handover`): on Android the scanner takes only photos that are copied already. While the photos are
  copied the scan does run slower, but with this the first picture is not sooner on Android 13 (2.4 and 3.3 -> 4.6 and 5.5 s) and the same
  on 16, the whole scan is the same on both, and one PC test fails. Android 10 and 11, one run each, went opposite ways.
- Round 70, iOS 17.5, 15 runs of 16 photos: in 6 of them one photo took 6 to 15 s to open. With every step timed it is always
  `createImageBitmap`; reading the file, waiting for the turn and drawing stay short. It is the first photo of a scanner. WebKit's source
  (Safari 17, `RemoteRenderingBackendProxy`) fits: a worker sets up its own link to the graphics process at its first picture and is
  blocked meanwhile.
- Round 71, 75 against live, iOS 17.5, 40 photos, 5 runs each: first picture 1.0 to 2.3 s instead of 4.7 to 20.4 s, but the scan is not
  faster (live 34 to 47 s; 75 32, 34, 47 and 74 s, the fifth page was never opened by the simulator). In the 74 s run three scanners
  were stuck together and came free at the same moment, so letting the others go ahead after 3 s does not cure it. The page never froze.
- Round 72: every scanner in Safari opens a tiny picture of its own while the models are still coming (`firstPicture`). iOS 17.5,
  16 photos: slowest photo with it 0.2 to 0.7 s in 5 of 5 runs, without it 0.6 to 16.4 s, 3 of 5 above 3 s. The tiny picture itself took
  up to 5.4 s, during the loading. PC 273 of 273 and 185 of 185.
- Round 73, final build 75 against live. iOS 17.5, 100 photos, 4 runs each: slowest photo with the tiny picture 0.3, 0.5, 0.8 and 5.3 s
  (that one was the first run after the simulator started, and finding faces was slow in it as well), live 0.3, 0.9, 6.5 and 8.3 s. Twelve
  pictures seen after 5, 5, 5 and 20 s, live 13 to 22 s. Whole scan 70 to 88 s, live 70 to 78 s: not faster, perhaps a little slower.
  iOS 18.6, 2 runs each: first picture 1.5 s, live 5.5 and 6.1 s; scan 85 and 95 s, live 101 and 111 s. iOS 16.4, 16 photos, 3 runs each:
  scan 84 to 96 s, live 85 to 123 s; one photo still took 6.4 s. The same people everywhere, nothing lost.
- Without the tiny picture a photo took more than 3 s to open in about half of all runs on iOS 17.5, up to 52 s. With it 1 of 9, 5.3 s.
- Round 74, final build 75: Android 13 and 16 fine (Android 16 all 100 seen after 3 s, as before). Android 9: no
  result, today's Chromium cannot be installed there any more; it has to be 1465706 (version 138).
- Version 75 is live since 25 Dec 2026. Real site, on the PC: Chrome and WebKit open it, scan 18 photos and send them, no errors.
- Round 75, Android 9 with Chrome 138, 100 photos without previews, 74 -> 75: first picture 10.1 -> 4.8 s, scan 117 and 114 s, the same
  people, everything sent, everything back after the page and the browser were closed.
- Is the scan slower with 75 on iOS 17.5? No. Photos 21 to 100 took 48 to 55 s in six runs without and 46 to 64 s in eight runs of
  75 (six of them 46 to 54); the two slow ones were slow in every step, also those that did not change. And no other step stalls: with
  the tiny picture nothing but that one first run has a step above 5 s.
- Round 76, version 76: an iPhone's original (HEIC) without a small copy inside, for example edited or saved by an app, is opened small
  by the page like other photos without one; before it stayed grey until it was scanned. 100 HEIC photos made with `sips`, live 75 and
  76 twice each. First 12 seen: iOS 17.5 15 and 17 -> 5 and 11 s, iOS 18.6 16 and 16 -> 9 and 12 s. Later ones and the whole scan are
  about the same (17.5 74 and 88, 80 and 90 s; 18.6 82 and 94, 84 and 87 s). The same people, nothing lost. PC 273 of 273 and 188
  of 188 (new test `original`). A photo straight from the camera has a small copy, for those nothing changes.
- Round 77, version 76, 100 photos: iOS 26.2 (iPhone 12 Pro), 26.5 and 27.2 (iPhone 17), Android 8, 10 with 2 GB, 11, 12 (Chrome 91), 14
  with 3 GB and 15: all scanned, the same people as ever, sent. On 8, 11 and 12 the robot could not close the browser (`am kill` does
  nothing there), so "everything back" was not tested. The weak Android 10 showed its first picture only after 39 s.
- Round 78, version 77: `engine/keep.js` opened all photos at once, because Android 13 and newer forget them otherwise. That is 200 MB
  to read before the first photo is whole. Android 12 and older forget nothing: there the beginnings are read first (7 MB for all, the
  small pictures are in them), then the photos in turn, three at a time, at most 60 MB in memory. 100 photos, 76 -> 77 in turns:
  Android 10 with 2 GB, photos with a small picture inside: first seen 17.5 and 5.7 -> 0.6 and 0.5 s, 96 seen 17.5 and 5.8 -> 5.3 and
  6.3 s. Without one: first 39 and 31 -> 12 and 14 s, twelve 83 and 46 -> 26 and 21 s (the last run of 76 was cut off by the lab's time
  limit). Android 9, 11 and 12: about the same. The same people, nothing lost. The copies are finished up to 4 s later on Android 9
  and 12. PC 280 of 280 and 188 of 188 (new test `inturn`).
- Round 79, dropped (branch `calm`): quick pictures for everything on the screen, also for the eight photos that are scanned next, and on
  Android 12 and older the copying only after that. On the PC with a scanner that only waits: screen full after 0.7 s instead of not after
  15 s. On simulated phones no gain. Twelve seen, live and new: Android 10 with 2 GB 29 to 38 and 33 to 37 s, Android 13 27 and 23 s, iOS
  17.5 and 18.6 4 to 5 and 4 to 7 s. From the end of the screen towards the scanner: Android 10 13 to 40 and 27 to 98 s, Android 9 21 and
  18 s, Android 14 13 to 26 and 12 to 28 s. One run of it had 24 of 100 scanned after 220 s, not explained.
- The photos "without a small picture" of rounds 77 to 79 were filled up to 4 MB, far more than WhatsApp sends. `small=1` in the lab makes
  them 1600 pixels wide (100 are 25 MB). The pictures come just as late with those: three scanners take every core.
- Round 80, dropped (branch `first`): the scanners wait until the screen is full, 3 s at most. Twelve seen, live and new: Android 10 87 and
  25 -> 13 and 47 s, Android 9 28 -> 29 s, Android 14 30 and 22 -> 27 and 27 s. No iPhone was tested.
  It also fails the PC test `changed`: all copies are finished before the scan, and a photo refused once is then not tried again. Runs of the same version differ up to
  three times, so such a gain has to be seen in the time one quick picture takes, not in the whole. Next: measure that one by itself.
- Round 81, version 78: timed one quick picture (branch `timing`). Android 14: opening it 0.03 to 0.3 s, `toBlob` 4.5 to 4.9 s. Chrome puts
  toBlob off until the page has nothing to do, on phones up to 4 s before it begins (canvas_async_blob_creator.cc), and that is why rounds 79
  and 80 gained nothing. `toDataURL` does it at once, but took 1.2 to 1.8 s to get the picture back from the graphics chip; with
  `willReadFrequently` a few ms. Half of 92 pictures now take less than 0.2 s. With that, step one of round 79 is worth it: without a graphics
  chip everything on the screen gets one. 100 photos of 1600 pixels, 77 -> 78, twelve and 24 seen: Android 9 24 and 48 -> 4 and 10 s,
  Android 10 with 2 GB 33 and 54 -> 23 and 85 s (another run 15 and 16 s, 77 in another 98 and 117 s), Android 14 24 and 49 -> 3 and 6 s,
  17 and 34 -> 3 and 7 s, Android 16 25 and 39 -> 4 and 12 s. iOS 17.5 (only without toBlob): the same as before. The scan is as fast as
  before, the same people. PC 286 of 286 and 190 of 190. Open: on Android 9 and 10 one picture per run needs 4 to 15 s to open, just when
  the scanners begin, and all others wait behind it.
- Round 82, version 79: the one picture that took 4 to 15 s was our own doing. A probe (branch `probe82`) timed small jobs during the scan:
  opening pictures never waits, reading files does, always from 4 s after the start. `previews()` in app.js read every photo the copier had
  not reported after 4 s, all at once, on a slow phone 50 and more. Now it waits until the copier has said nothing for 4 s and reads one after
  the other. Longest file read on Android 10 and 9: 4.2 to 10.3 s -> 0.7 s (one run). Twelve of 100 photos seen, 78 -> 79, Android 10 with
  2 GB: 13 -> 6 s (with the probe in it), 12 -> 9 s, 21 -> 9 s. Android 9 and 14, and photos with a small picture inside: the same. The
  24th photo is below the screen on some phones and then waits for the scan (once 14 -> 40 s), so only the first twelve are compared. PC 288
  of 288 and 191 of 191 (new test `slowstart`; `original` was repeated alone, Windows had locked its file).
- Round 83, version 80: on Android the screen below gets its quick pictures too, for whoever scrolls. 50 of 100 photos of 1600 pixels seen,
  79 -> 80: Android 8 39 -> 4 s, 9 55 -> 4 s, 10 with 2 GB 37 -> 4 s (twice), 13 52 and 69 -> 4 and 5 s, 14 95 and 90 -> 9 and 6 s, 15 61 -> 4 s,
  16 31 -> 3 s. The scan takes as long as before, the first twelve too.
  Old browsers: Chrome before 112 and Safari 15 refuse `imageOrientation: 'from-image'`. The scanner had a way around that, the quick
  pictures (app.js) and the JPEG copies (copies.js) did not. Android 12 with Chrome 91, three runs each: twelve seen after 42 to 64 -> 25 to 32 s,
  fifty after 100 to 156 -> 44 to 57 s, the scan 5 to 14 % longer (it had no quick pictures to make before). And nobody waits 4 s any more for
  a copier that has said it cannot work (Chrome before 102). Open: there the first photo still takes 16 s.
  Not on iPhones: with the screen below, fifty were seen after 15 to 22 s instead of 41 to 60 s (iOS 17.5, 18.6), but on iOS 26.2 nothing
  moved for 25 to 41 s in three of five runs (live: once, 14 s). Idea for later: make sure that two photos are never open at once there.
  Version 80 on iOS 26.2 is as 79. Version 79 on iOS 16.4, 17.5, 18.6, 26.2, 26.5 and 27.2: all right.
  Android 11's own robot has Chrome 83 and cannot scan (91 is the least); the page says "Update Chrome", which is right.
  PC 294 of 294 and 194 of 194 (new tests `oldword`, `nocopier`).
- Round 84, version 81: iPhones get the quick pictures of the screen below as well. A probe (branches `spy84live`, `spy84below`, `spy84new`)
  timed every opening: saving each quick picture as a JPEG held the page up for 70 to 140 ms in Safari, only to open it again. Now the opened
  picture goes on the page as it is (a canvas with `bitmaprenderer`). 100 photos, medians 80 -> 81, twelve seen / fifty seen: iOS 17.5
  13 / 67 -> 4 / 12 s, 18.6 4 / 34 -> 4 / 10 s, 26.2 (eight runs each) 5 / 53 -> 5 / 14 s, 27.2 6 / 53 -> 3 / 10 s, 16.4 (one run) 38 / 158 ->
  15 / 42 s. HEIC without a small picture inside (26.5, 18.6): fifty after 35 to 76 -> 17 to 27 s, twelve about the same. The price: the scan
  takes about a tenth longer (17.5 the same, 18.6 62 -> 76 s, 26.2 89 -> 99 s, 27.2 93 -> 97 s). Slow starts (twelve seen after more than 10 s)
  come in both: 26.2 live once in eight, 81 twice in eight, both on the same Mac. Sort the lab's messages by `ms` before looking for
  standstills: they arrive out of order, and the "25 to 41 s" of round 83 were partly that.
  Chrome before 97 (Android 12 in the lab): it always draws on the graphics chip, and each scanner needed 5 to 6 s to get hold of that at its
  first photo, one after the other, with the page waiting behind them. `firstPicture()` does it while the models load now, and the quick
  pictures go on the page as they are (440 ms each to save). First / twelve / fifty seen: 18 to 26 / 18 to 42 / 33 to 74 -> 1 / 2 to 4 /
  3 to 7 s. Android 8, 10, 13, 14 and 16 as before. PC 296 of 296 and 194 of 194 (new test `oldcanvas`).
  The lab hides the simulator's own error messages now: twice Android 16's home screen hung and its message lay over the page.
- Round 85, version 82: a repair. NEVER put an ImageBitmap that Safari shrank on the page (`transferFromImageBitmap`): Safari keeps the whole
  opened photo behind it, 33 MB for one of 8 megapixels. Version 81 did that and was live for an hour (26 Dec 2026, 08:03 to 08:59 UTC). 300 photos
  picked while the models are still coming (`early=1`), most memory: version 80 331 MB, 81 9.8 GB, a limit of 80 such pictures 1.3 GB, 82
  262 MB. A real iPhone closes the page at about 1.5 GB, so 81 could already die with 100. The simulator has no limit and shows nothing; its
  memory was written down all along, and nobody looked. Now `collect.sh` prints it for every phone (`lab/memory.py`), with an ALARM above 1 GB.
  82 saves the quick pictures as JPEGs again, for old Chromes as well, and keeps the rest of round 84: the screen below on iPhones and the
  drawing surface set up early. 100 photos, fifty seen, 80 -> 82: iOS 17.5 39 -> 15 s, 26.2 45 -> 26 and 18 s, 27.2 56 -> 15 s; the first twelve
  the same or a few seconds later (3 -> 5, 4 -> 5 and 9, 8 -> 4 s). Most memory with 100 photos: 793 -> 957, 810 -> 777 and 826, 783 -> 750 MB.
  To look at: why 17.5 took more. The speeds of round 84 for iPhones and Chrome 91 belong to version 81 and are gone in part.
  PC 297 of 297 and 192 of 194 (`previews` in WebKit failed in the full run and passed four times of four alone).
- Round 86, version 83: Chrome 138, the last one for Android 8 and 9, lets used memory pile up during a scan: 0.6 GB before, 2.4 GB after 100
  photos, in every old run with that Chrome (newer ones stay level). Not the picture decoder: the same without it (`mem-off`, `mem-buffer`).
  Every photo left about 18 MB for the browser to clear away: the working copy, the numbers for the models, two drawing surfaces. The scanner
  now uses them again for the next photo or lets go of them at once (`numbers`, `letGo` in worker.js). Most memory with 100 photos, 82 -> 83:
  from the real picker, one run each, Android 8 2420 -> 1794 MB, Android 9 2407 -> 1893; handed over by the lab, two runs each, Android 8
  2222 and 2190 -> 1783 and 1782, Android 9 1881 and 2138 -> 1586 and 1610. No clear difference on Android 13 (Chrome 109), 16 (Chrome 162),
  iOS 17.5 and 26.2. The same faces, outfits and people everywhere, and no clear change in speed. PC 297 of 297 and 195 of 195.
  The higher number of iOS 17.5 in round 85 was the first run on a fresh machine: this time version 83 went first and had it (975, then 769 MB).
  Next: 1.8 GB is still a lot for a phone with 3 GB; four scanners take 1.4 GB of it from the first photos on. `growth.py` shows memory over a scan.
- Round 87, version 84: outfits and faces go through the models two at a time, not eight. A scanner's memory grew from 73 to 126 MB with the first
  crowd and never shrinks again (`lanes=1` on the PC; 88 with four, 73 with two or one: that is what the models need). Just as fast, and the numbers
  are the same to the last digit. Arena or memory pattern switched off: no gain. Most memory with 100 photos, 83 -> 84, two runs each: iOS 17.5
  995 and 788 -> 608 and 624 MB, 26.2 812 and 771 -> 689 and 664, Android 8 1698 and 1788 -> 1563 and 1626, 13 (Chrome 109) 1558 and 1599 -> 1383 and
  1560, 16 (Chrome 162) 1410 and 1457 -> 1296 and 1307. Android 12 (Chrome 91) did not get through 100 photos in the lab's 240 s with either.
  PC 297 of 297 and 195 of 195.
- Round 88, version 85: Chrome before 97 puts quick pictures on the page as they are again (0.25 MB each, at most 150 of them), Safari never. Android 12
  with Chrome 91, 100 photos, 84 -> 85, two runs each: twelve seen after 24 and 19 -> 8 and 8 s, fifty after 104 and 67 -> 18 and 16 s. Most memory
  the same, 1.8 GB. 300 photos picked while the models are still coming: 458 -> 519 and 520 MB, 150 seen after 91 -> 36 and 21 s. PC 297 and 195, all passed.
  The lab sometimes misses one or two of its 17 photos (`photo-failed`), and the face counts then differ: look at that before blaming the app.
- Round 89, Android 12 with Chrome 91 scans slowly (1.8 to 2.2 s per photo). Not because of the graphics chip: `canvastest` (lab/oldcanvas.html) times
  every step of a photo there. Cutting everything out costs a few tenths of a second per photo, and none of three ways around the chip is quicker (in
  strips that stay small 5 to 10 times slower: every size goes to the chip in a scanner, also 112x112). The models take the rest. Nothing changed.
- Round 90, version 86: a scanner unpacks 30 MB of numbers, copies them into the models, 30 MB more, and never needs either again. Both are given back at
  once now (`giveBack`: `transfer(0)`, before Chrome 114 and Safari 17.4 sent to nobody). Most memory with 100 photos, 85 -> 86, two runs each:
  Android 8 1635 and 1707 -> 1591 and 1542 MB, 12 1751 and 1832 -> 1699 and 1751, 13 1557 and 1614 -> 1417 and 1482, 16 1311 and 1290 -> 1224 and 1210;
  iOS 17.5 784 and 604 -> 616 and 583, 26.2 632 and 632 -> 635 and 614, 16.4 (40 photos, one run) 799 -> 770. The same people everywhere.
  Scans of 100: no clear change, only iOS 17.5 was slower, 88 and 91 -> 122 and 96 s; the change only touches the start, so look at it again next time.
  PC 297 of 297 and 195 of 195.
- Round 91, nothing changed. Is 86 slower on iOS 17.5 (round 90)? No: 100 photos, two Macs, in turns, 85 took 63 to 98 s (five runs), 86 took 59 to 79 s
  (four; in a fifth the simulator stayed on its lock screen and the app was never opened).
  The slow starts on iOS 26.2: 18 starts with 24 photos, every step timed (branch `spy91`), and none froze. Twelve were seen after 2.9 to 12.5 s, and
  the two slowest were on a Mac that was slow at everything (scanners ready after 35 to 54 s instead of 5). In 14 of 18 the four scanners each
  opened a photo before the page got its turn, 1 to 2 s.
  So (branches `first1`, `first6`, with 86 in turns) the page opens its first one or six photos before the scanners may. Medians of 86 / one / six,
  first and twelve seen: iOS 26.2 (six runs each, 24 photos) 1.7 and 5.1 / 2.2 and 6.1 / 1.1 and 4.3 s; 17.5 (two each, 100 photos) 0.7 and 3.9 /
  1.5 and 5.6 / 0.7 and 4.5 s; 18.6 (two each) 1.1 and 4.3 / 1.1 and 4.1 / 1.2 and 4.5 s. The scan takes as long, the same people. One gains nothing,
  six perhaps half a second on 26.2 only, less than two runs of the same version differ. Dropped. PC 297 of 297 and 201 of 201 with it.
- Round 92, version 86 on every phone there is a simulator for, 100 photos each. Android through the real picker, then sent to a friend, 10 at a time:
  8, 9 and 10 (2 GB), 11 (3 and 4 GB), 12 (Chrome 91), 13 (Chrome 109), 14 (3 GB), 15 (Chrome 124), 16: nothing lost anywhere, the main people as before.
  Fifty seen after 3 to 20 s, the scan 71 to 250 s (Android 14 with 3 GB the slowest, 12 took 217 s). Two first came back empty because of the lab: the
  robot tapped while the screen was still black (11), and Chrome 91's own picker shows grey tiles, as 109 and 113 do (`plain=1`).
  iPhone: converted photos on 18.5, 26.4, 26.5, 27.0, 27.2, originals (HEIC) on 17.5, 18.6, 26.2, 26.5, 27.2: nothing lost, the same people. 16.4: the
  simulator never opened the page this time; 86 passed there in round 90.
  One bad start: iPhone 12 Pro, iOS 26.2, originals: nothing for 48 s, then all as always. The page was alive, but neither it nor the scanners got a photo
  open, and afterwards each took 0.3 s. Round 91 had looked for this with converted photos only.
  Not explained yet. Branch `spy92` with the lab's `look=1` checks every second whether reading a photo or the queue `ab3ath-open` is stuck; run 51976594232
  gave no result (no free Mac, then too slow). Work stopped here on 26 December 2026, with version 86 live. Whoever goes on starts with that.
