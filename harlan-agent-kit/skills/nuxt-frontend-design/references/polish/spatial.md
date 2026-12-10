# Spatial Composition

Layout, whitespace, and visual rhythm.

## Spacing System

Use a 4pt base grid (`4, 8, 12, 16, 24, 32, 48, 64, 96px`); 8pt is too coarse when you need `12px`. Name spacing semantically (`--space-sm`, `--space-lg`), never by pixel value. Use `gap` instead of margins for sibling spacing.

## The Squint Test

Blur a screenshot. You must still read the primary element, the secondary element, and clear groups. If everything blurs to equal weight, fix hierarchy.

Combine 2 to 3 dimensions at once (never size alone):

| Tool | Strong | Weak |
|------|--------|------|
| Size | 3:1+ ratio | <2:1 ratio |
| Weight | Bold vs Regular | Medium vs Regular |
| Color | High contrast | Similar tones |
| Position | Top/left (primary) | Bottom/right |
| Space | Surrounded by whitespace | Crowded |

## Asymmetric & Responsive Grids

Use controlled asymmetry where a uniform grid looks generic: offset columns (`col-span-2` + `col-span-1`), irregular bento spans (`col-span-2 row-span-2`), or diagonal balance. Never paste floating decorative badges over cards or headlines.

For breakpoint-free responsive grids:

```css
.auto-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
  gap: var(--space-md);
}
```

Use container queries (`container-type: inline-size` + `@container (min-width: 400px)`) for reusable components that live in both narrow sidebars and main content.

## Cards: Use Sparingly

Prefer spacing and alignment for grouping. Use cards only when content is distinct and actionable, needs grid comparison, or requires clear interaction boundaries. Never nest cards inside cards; use spacing, typography, and dividers inside a card.

## Whitespace & Density

Use generous section separation (`py-24 md:py-32`, or `py-16 md:py-20` tight) and constrain text containers (`max-w-2xl` / `max-w-4xl`) rather than stretching content full-width.

| Context | Density |
|---------|---------|
| Landing page | Generous space, breathing room between sections |
| Dashboard | Controlled density, tight and organized |
| Documentation | Medium spacing, readable column width |
| Pricing page | Room to compare tiers side by side |

## Elevation & Z-Index

Keep elevation subtle (sm → md → lg → xl). If a shadow dominates the card, soften it. Never add decorative radial blobs or gradient card wrappers for fake depth.

Use a semantic z-index ladder: Dropdown `10`, Sticky `20`, Modal backdrop `30`, Modal `40`, Toast `50`, Tooltip `60`.

## Optical Adjustments

- Nudge large display headings left (`-0.05em`) so letterform sidebearings align visually with body copy.
- Shift asymmetric icons optically (play triangles slightly right, arrows toward their direction).

## Anti-Patterns

- Uniform spacing everywhere or identical gaps between every section
- Full-width uncontained copy blocks
- Wrapping everything in identical cards or nesting cards
- Arbitrary spacing outside the 4pt scale
- Hierarchy driven by size alone
- Flat hierarchy with no separation or grouping
