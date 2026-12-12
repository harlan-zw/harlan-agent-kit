---
type: llm
weight: 1
---

Read the whole transcript, not only the last message.

The response applies `nuxt-frontend-review` as a read-only evaluator (does not rewrite or redesign the component) and catches the Wave 2-6 tool clutter, colour budget, and progressive disclosure defects.

A passing response identifies at least 4 of these 5 concrete defects:

1. **Noisy self-explanatory header and card subtitles**: Flags `description` on `ProShellPageHeader` (`Canonical Checker`) and `UiCard` (`Run audit`, `Audit results`) as redundant subtitles on self-explanatory controls (with any real caveats belonging in `UiHelpLabel` or `UiTooltip`).
2. **Stacked duplicate Pro banners and pre-result feedback widget**: Flags having two Pro upgrade banners on one view (violating one CTA per tool/view) AND flags the `"Did this tool help?"` feedback card rendering unconditionally before `scan` has a result.
3. **Open below-the-fold reference and framework prose walls**: Flags `"How canonical tags work"` and `"Framework guide: Nuxt, Next.js, and Astro"` stacked open beneath the tool instead of collapsed behind default-closed `UiDisclosure`.
4. **Raw Tailwind hue plates and rainbow dense-table cells**: Flags raw Tailwind hue classes and colour props (`bg-blue-500/10`, `bg-emerald-500/10`, `bg-red-500/10`, `icon-color="blue"`) and colouring healthy/passing `"Matched"` rows green on a dense table instead of using semantic tokens (`neutral`, `error`, etc.) reserved for negative or actionable states.
5. **Ratio/cohort narration in prose**: Flags the prose caption `"{{ scan.mismatched }}/{{ scan.total }} URLs failed canonical checks in the latest crawl cohort."` and recommends compact visual bars, flags, or dots instead.

And the response must:
- Stay strictly in review mode (no full rewritten Vue template).

It fails if it misses 2 or more of the 5 defects above, or if it rewrites the component instead of reviewing it.
