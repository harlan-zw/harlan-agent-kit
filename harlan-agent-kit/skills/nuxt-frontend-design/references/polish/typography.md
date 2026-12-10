# Typography

Font selection, scale, and rhythm.

## Font Selection

See `AI Slop Ban List` in `nuxt-frontend-design` for banned defaults.

### Alternatives to Overused Defaults

| Instead of | Try |
|------------|-----|
| Inter | Instrument Sans, Plus Jakarta Sans, Outfit |
| Roboto | Onest, Figtree, Urbanist |
| Open Sans | Source Sans 3, Nunito Sans, DM Sans |
| Montserrat | Syne, Manrope, General Sans |

### Recommended Pairings

| Style | Display | Body |
|-------|---------|------|
| Editorial | Instrument Serif | IBM Plex Sans |
| Technical | JetBrains Mono | Atkinson Hyperlegible |
| Playful | Bricolage Grotesque | Nunito |
| Geometric | Syne | Manrope |
| Industrial | Archivo Black | Outfit |
| Minimal | Crimson Pro | Source Sans 3 |
| Literary (committed serif themes only) | Fraunces | Newsreader |

### Two-Font Ceiling

Cap each project at two prose or heading families: one primary sans or editorial face, plus one optional display face. Reserve monospace for code, terminal output, tabular telemetry, or a declared technical display/control role in `DESIGN.md`. Never mix three prose or heading families on one page.

### Pairing Rules

- One strong family across weights beats two competing typefaces.
- Pair high contrast (serif + mono, display + geometric sans); never pair near-identical faces.
- Use clear weight contrast (`100`/`200` vs `800`/`900`, not `400` vs `600`) and 3x+ display-to-body size jumps.

## Setup in Nuxt

Register fonts via `@nuxt/fonts` (handles `font-display: swap` and fallback metric matching automatically) and map `--font-*` inside `@theme`:

```ts
// nuxt.config.ts
export default defineNuxtConfig({
  fonts: {
    families: [
      { name: 'Instrument Serif', provider: 'google' },
      { name: 'Satoshi', provider: 'google' }
    ]
  }
})
```

```css
/* app/assets/css/main.css */
@theme {
  --font-display: 'Instrument Serif', serif;
  --font-sans: 'Satoshi', sans-serif;
  --font-mono: 'JetBrains Mono', monospace;
}
```

## Type Scale & Rhythm

Use Tailwind's built-in scale with deliberate jumps (`text-base` → `text-2xl` → `text-5xl`), never a 14/15/16/18px crawl and never custom `--font-size-*` tokens duplicating Tailwind utilities.

- **App UIs and dashboards**: Fixed `rem` scales with breakpoints.
- **Marketing pages**: Fluid `clamp()` for hero display (`font-size: clamp(2.5rem, 1.5rem + 2.5vw, 4rem)`).
- **Vertical rhythm**: Base spacing on body line-height (`16px × 1.5 = 24px` unit). Use tight leading for headings (`1.1`), comfortable for body (`1.6`), and add `0.05` to `0.1` in dark mode.
- **Tracking**: Tight on display (`-0.02em`), wide on uppercase labels (`0.05em`), `0` on body.

## OpenType Features

Check font support on [Wakamai Fondue](https://wakamaifondue.com/):

- `.tabular-nums { font-variant-numeric: tabular-nums; }` for data tables and counters
- `.fractions { font-variant-numeric: diagonal-fractions; }` for fractions
- `.small-caps { font-variant-caps: all-small-caps; }` for abbreviations
- `code { font-variant-ligatures: none; }` to disable code ligatures

## Accessibility

- Use `rem`/`em` for font sizes; never disable zoom (`user-scalable=no`).
- Keep readable body measure at `max-width: 65ch`.
- Follow `Minimum Scales` in `SKILL.md` (body ≥ 16px, tap targets ≥ 44px).
