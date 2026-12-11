# ab3ath etsawer: design

**World: Par Avion.** The app is an airmail envelope. Photos arrive as a pile of mail, get sorted into one envelope per friend, and each send lands a red postmark on that friend's stamp. Light only; there is no dark theme.

## Palette
| Token | Hex | Use |
|---|---|---|
| `--paper` | #F6F8FC | page (airmail sheet) |
| `--paper-raised` | #FFFFFF | envelope, sheets, stamp paper |
| `--paper-sunk` | #E8EDF6 | tracks, wells |
| `--ink` / `--ink-2` / `--ink-3` | #1B2238 / #47526E / #5B6683 | text, all AA on paper |
| `--blue` | #1F4FA3 | every action; white on it 7.6:1 |
| `--blue-soft` | #E3EBF8 | secondary buttons, chips, row Send |
| `--red` | #D9363E | the postmark and the chevron border only |
| `--red-text` / `--danger` | #B3262E | destructive text |

## Type
- Display and numbers: **Archivo** 600 to 800, self-hosted (`assets/fonts`), tracking -0.03em.
- Body: the platform sans at 17px.

## Materials
- **Chevron border** (`--chevron`): a red and blue diagonal stripe. Used on the top edge, the sheet tops, the home envelope and the progress bar. Nowhere else.
- **Stamps:** every face is a perforated stamp (CSS mask, `--perf` pitch).
- **Postmark:** a red ring reading SENT that lands on a friend's stamp once their photos are sent. It is the only "sent" signal; the pill just turns quiet.
- **Etiquette:** the blue PAR AVION label with «ابعث التصاور».

## Logo
`assets/brand/mark.svg` is a postal-blue stamp with a white Archivo "3" and two red cancellation waves. App icons (`icons/`) come from `assets/brand/icon-*.svg`: the stamp on an airmail-bordered square.

## Motion
- Exponential ease-out everywhere.
- Sheets use the drawer curve.
- The one authored moment is the postmark stamp-down (520ms).
