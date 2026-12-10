# Brand mode

Use this reference when running `lab` for a product brand, logo, lockup, favicon cuts, or brand UI motifs.

## 1. Study reference brands

Read the `DESIGN.md` and brand mark code of each brand the user names. Write down why each one works.

Example:

- The gscdump mark pictures its rising data record. Halftone dither draws it, and the oldest slice takes the accent.
- The Nuxt SEO mark is the Nuxt peak drawn in `░▒▓█` glyphs.

Lesson: the mark pictures the product. One texture draws it, and every other motif reuses that texture. The accent colour means one specific thing.

If the user names no reference, choose two strong brands from the same category and name them in the reply.

## 2. Write the thesis

Put the thesis in `app/lab/brand/lab.ts` (`mode: 'brand'`):

- State the texture atom, what the accent means, and the motion that belongs to the texture.
- Define the two-layer split. Layer 1 (Timeless Instrument) owns ~80% of marketing and ~95% of app UI. Layer 2 (Expressive World) owns ~20% and ~5%.
- Include a comparison note across the reference brands and the proposed direction.

## 3. Load logo-design guidance

Before drawing logo variants, read the installed `skilld` Skill and load
[kaankiziltug's logo-design Skill](https://skilld.dev/gh/kaankiziltug/logo-design-skill/logo-design):

```bash
skilld run kaankiziltug/logo-design-skill/logo-design --json
```

Check the exit code and `_tag` before reading the returned instructions.
Use `run` for this task; do not install it unless the user asks to keep it.
If loading fails, report the error instead of claiming the Skill was used.

Apply its concept exploration, geometric construction, typography, and optical refinement guidance:

- Consider a custom wordmark or ligature alongside standalone marks.
- Check each logo in one colour, reversed, and at actual 32 px and 16 px sizes.
- Draw dot fields on a `<canvas>`, not with braille or rare glyphs (rare glyphs fall back to system fonts with uneven widths).
- When drawing on a `<canvas>`, watch theme changes (via `useLabColorMode()` or a `MutationObserver` on `<html>`) so dark and light ink stay accurate.

## 4. Lock upstream gates before fan-out

Lock each stage in order before fanning out full page variants. Skipping upstream locks causes rework across downstream screens.

1. **Territory**: Agree on the visual world, Layer 1 vs Layer 2 split, and reference comparisons.
2. **1-colour mark**: Lock the standalone mark silhouette in pure monochrome at 32 px and 16 px.
3. **Wordmark**: Lock typography, spacing, and mark-plus-wordmark lockup.
4. **Restraint proof**: Prove Layer 1 stays calm on one real utility screen before adding brand flair.
5. **Character and asset sheet**: Lock one consistent illustration style, stroke weight, and transparent cutout quality across poses.
6. **Micro to page**: Validate small UI motifs first, then compose full page variants.

Keep every variant file at or under 350 lines. Extract shared mock fixtures or helpers into `_Helper.vue` or `data.ts`.

## 5. Structure the pieces

Use piece-letter filenames in `app/lab/brand/variants/`:

- `today.vue`: current logo and motifs.
- `1a-<name>.vue`, `1b-<name>.vue`, `1c-<name>.vue`: Piece 1 (logo, lockup, 32 px and 16 px favicon cuts).
- `2a-<name>.vue` through `5c-<name>.vue`: Pieces 2 to 5 (small UI motifs tied to the product pitch).
- Optionally add `6a-together.vue` composing your picks into one realistic product screen.
