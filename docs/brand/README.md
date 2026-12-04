# Gloss logo

An owl built from two lenses: the blue **G** is the ear, the orange eye is the eye. Owls hear and see unusually well, which is what Gloss does in a meeting.

## Files

| File | Use |
| --- | --- |
| `gloss-mark-light.svg` | Full mark on light backgrounds |
| `gloss-mark-dark.svg` | Full mark on dark backgrounds |
| `gloss-mark-small-light.svg`, `gloss-mark-small-dark.svg` | Simplified mark for 48 px and below (no facial disc, slimmer tufts) |
| `gloss-app-icon.svg` | App icon master, 1024 × 1024; used at 64 px and above |
| `gloss-app-icon-small.svg` | App icon below 64 px; also `public/favicon.svg` |

The README pictures (the screenshots `docs/images/*.webp` and the animated demo `docs/images/demo-*.svg`) and the GitHub social preview (`social-preview.png`, 1280 × 640, uploaded under Settings → Social preview) are made by `npm run screenshots` from made-up sessions in `scripts/fixtures/`. Run it again after changing the interface.

Exports in the app:

- `electron/icon.ico`: Windows exe, installer, window and taskbar icon. 16–48 px frames use the small design, 64–256 px the full one.
- `electron/icon.png`: 512 × 512, window icon on macOS and Linux.
- `public/favicon.svg`: browser tab.

## Colours

The blue is the app's brand colour. The orange is Apple's system orange; in the app it is the `--logo-orange` token and is used only for the logo, because orange in the interface means a warning or an alert. The in-app mark (`src/components/app/gloss-mark.tsx`) draws with these tokens, so it follows the theme.

| | Light background | Dark background |
| --- | --- | --- |
| Blue (G, left brow) | `#0071E3` (`--brand`) | `#0A84FF` (`--brand`) |
| Orange (eye, right brow) | `#FF9500` (`--logo-orange`) | `#FF9F0A` (`--logo-orange`) |
| Beak | `#1D1D1F` (`--fg`) | `#F2F2F4` (`--fg`) |
| App icon tile | `#1C1C1E` | `#1C1C1E` |

All lines in the full mark share one stroke width (6.5 on its 200 × 120 grid).
