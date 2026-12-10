# Brand mode

Use for product brands, logos, lockups, favicon cuts, or brand UI motifs.

## 1. Study reference brands

Read `DESIGN.md` and brand mark code for each brand the user names (or pick two category leaders and name them). Note why each works: the mark pictures the product, one texture draws it and repeats across motifs, and the accent colour means one specific thing (for example gscdump's halftone rising record or Nuxt SEO's `░▒▓█` peak).

## 2. Write the thesis

Put the thesis in `app/lab/brand/lab.ts` (`mode: 'brand'`):

- State the texture atom, accent meaning, and matching motion.
- Define the two-layer split: Layer 1 (Timeless Instrument, ~80% marketing / ~95% app UI) vs Layer 2 (Expressive World, ~20% / ~5%).
- Compare the proposed direction against the reference brands.

## 3. Load logo-design guidance

Before drawing logo variants, read the installed `skilld` Skill and load [kaankiziltug's logo-design Skill](https://skilld.dev/gh/kaankiziltug/logo-design-skill/logo-design):

```bash
skilld run kaankiziltug/logo-design-skill/logo-design --json
```

Check exit code and `_tag` first; use `run` (do not install unless asked); report errors instead of claiming use. Apply its concept, geometry, type, and optical refinement rules:

- Explore custom wordmarks or ligatures alongside standalone marks.
- Verify every logo in one colour, reversed, and at actual `32 px` and `16 px` sizes.
- Draw dot fields on `<canvas>`, never braille or rare glyphs (uneven system fallbacks). Watch theme changes via `useLabColorMode()` or a `MutationObserver` on `<html>`.

## 4. Lock upstream gates before fan-out

Lock each stage in order before fanning out full pages:

1. **Territory**: Visual world, Layer 1/Layer 2 split, reference comparisons.
2. **1-colour mark**: Monochrome silhouette at `32 px` and `16 px`.
3. **Wordmark**: Type, spacing, and mark-plus-wordmark lockup.
4. **Restraint proof**: Calm Layer 1 utility screen before adding flair.
5. **Character and asset sheet**: One consistent illustration style, stroke weight, and clean transparent cutouts across poses.
6. **Micro to page**: Validate small UI motifs before full-page variants.

Keep each variant file at or under 350 lines; extract shared helpers or fixtures into `_Helper.vue` or `data.ts`.

## 5. Structure the pieces

Use piece-letter filenames in `app/lab/brand/variants/`: `today.vue`, `1a` to `1c` (logo, lockup, `32 px`/`16 px` favicon cuts), `2a` to `5c` (product-tied UI motifs), and optional `6a-together.vue` (picks composed on one real screen).
