# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users
The friend who took everyone's photos: after a night out, a trip, a dinner, or a bigger occasion
(a wedding, a party) where one person ends up with dozens or hundreds of photos of other people.
They use their own phone, iPhone or Android, usually right after the event or the next morning.
Friends keep asking "send me the pics"; this person wants to answer everyone at once, fast.

## Product Purpose
Pick the photos from an outing; the app works out who is in each one and lets you send every
friend their own photos on WhatsApp with one tap per friend. Success: everyone has their photos in
a couple of minutes, with no scrolling through the camera roll person by person.

## Positioning
Everything runs on the phone (no upload, no account, no server). It recognises people by face and
also by body and outfit, so friends seen from behind or the side in the same outing are included.
Receivers install nothing: photos arrive in a normal WhatsApp chat.

## Operating Context
Mobile web app (PWA, add to Home Screen), opened one-handed on a phone. Flow: choose photos from the
system picker, watch the scan, review people, name or fix them, send through the system share sheet
to WhatsApp, one friend at a time or "send to everyone" guided. Saved names persist on the device.

## Capabilities and Constraints
- Static files on GitHub Pages; no backend. On-device AI in a Web Worker (onnxruntime-web, WebGPU
  with CPU fallback). Models are cached for offline use after the first visit.
- Sharing uses the Web Share API; the phone requires one tap per share (no silent sending).
- People: face grouping, outfit matching within one batch, naming (remembered across sessions),
  merge, hide ("not a friend"), leave photos out, batched shares.

## Brand Commitments
- Name: "ab3ath etsawer" (Tunisian Arabizi for "send the pictures"). Short form "ab3ath" allowed.
- Voice: English with a few Tunisian touches for personality.
- The previous logo, palette and dark theme were explicitly rejected by the user; do not reuse them.
  The user asked for a lighter palette.

## Evidence on Hand
No testimonials, user numbers, press or logos exist. Do not invent any.

## Product Principles
1. One tap per friend is the floor; every other step should disappear or be optional.
2. Nothing leaves the phone; say so plainly, never as marketing fluff.
3. The friends' photos are the content; the interface stays out of their way.
4. Mistakes are cheap to fix (merge, hide, leave out, undo), so the app can be bold in grouping.

## Accessibility & Inclusion
WCAG AA contrast, 44px touch targets, reduced-motion respected, works one-handed.
