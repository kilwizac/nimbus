# Nimbus brand assets

![Nimbus logo versions, app icons and social cards](overview.png)

The mark is one sky seen through three equal panes: separate agent sessions, side by side, in one workspace.

## Pick a file

| Use | File |
| --- | --- |
| Logo with name | `lockup/nimbus-horizontal-*`, or `lockup/nimbus-stacked-*` in tall spaces |
| Mark, 48 px wide and up | `mark/nimbus-primary.png` |
| Mark, 24–47 px wide | `mark/nimbus-simplified.svg` |
| Mark, 16–23 px wide | `mark/nimbus-micro.svg`, loaded as an image in a square slot |
| One colour, 32 px and up | `mark/nimbus-mono-ink.svg` on light, `mark/nimbus-mono-white.svg` on dark. Inline `mark/nimbus-mono.svg` in HTML to inherit the text colour |
| Name only | `wordmark/` |
| App icons | `icons/macos`, `icons/windows`, `icons/web` |
| Social and desktop | `social/`, `wallpaper/` |

`on-dark` and `on-light` describe the background. PNG lockups use the textured artwork. SVG lockups use the simplified mark, so use the SVG when the mark is under 48 px wide.

Choose by displayed width, before screen density. A 26 px mark on a 2× display still uses the simplified version.

## Construction

The mark is 776 × 672 units: three 240-unit panes with 28-unit gaps. The four outside corners have a radius of 104 and the rest 28.

| | Horizontal | Stacked |
| --- | --- | --- |
| Type size, relative to a 776-unit mark | 430 | 284 |
| Mark to name | 280 to the edge of the N | 168 to the cap top |
| Alignment | Capital N centred on the mark | Name centred on the mark |
| Smallest mark width | 24 px (one colour: 32 px) | 48 px |

Leave clear space of 168 units, a quarter of the mark's height, on every side.

## Colour

| Name | Hex | Contrast on Ink | Contrast on Paper |
| --- | --- | --- | --- |
| Sky | `#0C2154` | 1.21:1 | 13.9:1 |
| Cobalt | `#2553C4` | 2.77:1 | 6.08:1 |
| Periwinkle | `#7A95F4` | 6.62:1 | 2.55:1 |
| Violet | `#8E66C7` | 4.35:1 | 3.88:1 |
| Rose | `#DA9BB7` | 8.34:1 | 2.02:1 |
| Amber | `#FAA869` | 9.69:1 | 1.74:1 |
| Cream | `#FFE7AE` | 15.41:1 | 1.09:1 |
| Ink | `#111216` | 1:1 | 16.87:1 |
| Paper | `#F4F3F0` | 16.87:1 | 1:1 |

Body text needs at least 4.5:1. Cobalt works for text on Paper. Periwinkle, Rose, Amber and Cream work for text on Ink. Sky is close to Ink, so never use it for text or thin lines there. The colours describe the artwork. They do not stand for particular agents. `tokens.css` and `tokens.json` hold the full set, including the app neutrals and the gradient.

## Type

- **Young Serif**, with −0.025 em tracking, sets the name and nothing else.
- **Geist** sets body text and the interface.
- **Newsreader**, weight 400 with −0.032 em tracking, sets large headlines only.

The name is already outlined in every logo file. Do not retype it.

## Rules

1. Place the colour mark on Ink, Paper, black or white. On photos or strong colours, use the one-colour version.
2. Keep the three panes together. Do not crop, separate, reorder or restyle them.
3. Do not recolour, outline, tilt, stretch or add effects to the mark.
4. Do not shrink the textured mark below 48 px.
5. Do not put a tile behind the mark in a logo with the name. The tile belongs to the app icon only.
6. Write the name as Nimbus, never NIMBUS or nimbus.
