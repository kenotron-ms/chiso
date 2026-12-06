# Chiso bowl artwork

These lossless raster masters preserve the Gemini-generated folded-bowl family.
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

The exporter crops/resizes the finished artwork, uses duotone for compact
favicons and tritone for launcher artwork, and derives native alpha masks from
the original pixels. It does not reconstruct the logo with vector paths.
Android foregrounds fit inside the adaptive icon's 33dp safe radius. Monochrome
alpha retains the front fold; Mac gets a transparent rounded plate. Existing
native resource filenames stay in place for installed-app update continuity.

Plain's installed web icon follows the app color palette. A selected backdrop
uses its corresponding bowl variant. Manifest identity, start URL and scope stay
at `/`; older versioned icon URLs remain supported.
