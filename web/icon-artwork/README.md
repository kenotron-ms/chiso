# Chiso bowl artwork

These transparent lossless raster masters preserve the Gemini-generated folded-bowl family.
The original Lagoon duotone/tritone bowl is the identity anchor selected in the
logo session. Color-theme variants share its silhouette; backdrop variants give
the vessel its own folded-paper motif. Arcade uses the revised three arches.

The 13 color-theme pairs and 13 original backdrop pairs came from the selected
Gemini family. Night Grid, Wayfarer, Skybound and Moon Keep extend that same
family for the additional backdrop IDs in the release branch, using the original
Lagoon reference and each actual backdrop as inputs to `gemini-3-pro-image`.
Palette targets are deep teal `#174e56`, sea glass `#c4e7df` and middle teal
`#62a9a9`. Generated shading remains; exact spot-color separation is not claimed.

Rebuild committed platform exports with:

```sh
uv run --script web/scripts/build-chiso-icons.py
```

The generated presentation plates and shadows have been removed from the
masters' alpha channels. Their original RGB artwork is retained; the marks are
not reconstructed with vector paths. Keep replacement masters transparent so
the exporter cannot accidentally reintroduce a tile inside the OS icon canvas.

The exporter sizes the visible foreground, uses duotone for compact favicons
and tritone for launcher artwork, and preserves transparency in normal web and
Mac icons. Apple touch icons and maskable exports get one plain full-bleed
canvas, with the maskable mark inside its central safe circle. Android
foregrounds fit inside the adaptive icon's 33dp safe radius. Existing native
resource filenames stay in place for installed-app update continuity.

Each family also exports `stamp-ink.png` and `stamp-paper.png`: complementary
alpha layers derived from its duotone mark. New Chat colors these with the active
theme's accent at two quiet strengths. It follows the selected backdrop (or
Plain's color theme) without a background plate, border, or shadow.

Plain's installed web icon follows the app color palette. A selected backdrop
uses its corresponding bowl variant. Manifest identity, start URL and scope stay
at `/`; older versioned icon URLs remain supported.
