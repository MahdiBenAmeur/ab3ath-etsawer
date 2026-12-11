# ab3ath: design

**One quiet page.** The whole app lives on one page:

- Pick photos.
- Watch the people appear.
- Send each person their photos.

There are no screens to navigate and no pop-up sheets, except Settings. Tapping a name opens that person's photos in place, right under their line. Light only.

## Landing
The landing is the one loud moment, edge-to-edge postal blue:
- A huge "Send *everyone* their *photos.*" headline that alternates solid and outlined words. It uses `assets/fonts/inter-800-solid.woff2`, Inter 800 with overlapping shapes merged, so the outlines draw clean. It is sized from the screen width.
- «ابعث التصاور» in a softer white, right-aligned under the headline.
- Two rows of friend chips ("Amira · Send", "Youssef · Sent") drift past in opposite directions and run edge to edge. The friends are a drawn cast until 3 people are saved; after that, the real saved faces are used.
- A white "Choose photos" button.

## Scanning and results match the landing
The whole app stays blue; only the Settings sheet and an opened person are white.
- Headlines use the same face, one size down, with the second line outlined: "Finding people / 18 of 49" and "49 photos. / 9 people."
- People are white chips like the landing's: face, name, count, and a blue Send. Once sent, a chip empties to a see-through outline. When opened, it becomes a white card holding that person's photos and actions.
- While sending to everyone, the next chip and the button get a white ring.
- The Stop button is a white outline.

## Palette
| Token | Hex | Use |
|---|---|---|
| `--bg` | #FFFFFF | page |
| `--soft` | #F3F5F9 | empty tiles, tip box, quiet button |
| `--ink` | #1B2238 | text, the main button |
| `--ink-2` | #6B7590 | secondary text (4.7:1 on white) |
| `--sep` | #ECEFF5 | hairlines between people |
| `--blue` | #1F4FA3 | every "Send", links, the button while sending to everyone |
| `--red` | #B3262E | destructive only |

## Type
Inter, self-hosted (`assets/fonts`), with the platform sans as the fallback.

- Headline: 30px/600 at -0.03em, with its second line in `--ink-2`.
- Body: 16px.
- Small text: 13 to 14px.

## Layout
- Top: the wordmark, plus a "Settings" text link.
- Headline: "49 photos. / 9 people in them."
- People: one line each, with a 36px face, the name, the photo count, and a blue "Send" (it turns into a grey "Sent").
- Dock: one full-width ink button with a single line of small text under it.

## Send to everyone
Every WhatsApp share needs its own tap, so the big button walks down the list:

1. The first tap arms it. The next person's line lights up, and the button reads "Send to Amira · 1 of 9".
2. Each further tap sends to the highlighted person and moves on to the next.
3. "Skip" and "Stop" sit under the button.

## Motion
- Short fades and a 6px rise on entry.
- Nothing decorative.
