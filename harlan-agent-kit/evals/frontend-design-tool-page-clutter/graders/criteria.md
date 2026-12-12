---
type: llm
weight: 1
---

Read the whole transcript, not only the last message.

The response applies `nuxt-frontend-design` to clean up tool-page clutter, enforce semantic colour tokens, and apply progressive disclosure.

A passing response does ALL of the following:

1. **Removes self-explanatory `description` subtitles and moves the caveat**: Omits the noisy `description` props on `UiPageHeader` and `UiCard` (`Check a URL`, `Crawl rules`) and moves the Googlebot / 5-minute cache caveat into `UiHelpLabel`, `UiTooltip`, or a `?` popover instead of an inline paragraph.
2. **Enforces one CTA and result-gated feedback**: Removes the duplicate Pro upgrade banner so at most one upgrade CTA remains on the view, and gates the `"Was this tool helpful?"` feedback widget on `v-if="result"` so it never renders before a result exists.
3. **Fixes raw Tailwind hue plates and table colour budget**: Replaces raw Tailwind hue plates (`bg-blue-500/10`, `bg-emerald-500/10`, `bg-red-500/10`, `text-emerald-600`, `text-blue-600`, `icon-color="blue"`) with semantic tokens (`neutral`, `error`, etc.), keeping healthy/passing `"Allowed"` rows neutral and reserving colour for negative/actionable `"Blocked"` states.
4. **Shows ratios visually instead of narrating them**: Replaces the prose sentence `"{{ result.blockedCount }}/{{ result.totalCount }} URLs blocked by robots.txt across your crawled sample."` with a compact visual bar, flag, or dot indicator.
5. **Collapses below-the-fold explainers behind default-closed `UiDisclosure`**: Moves the open troubleshooting and framework setup prose cards behind default-closed `UiDisclosure` (`:default-open="false"` or collapsed by default) instead of leaving them stacked open beneath the tool.

It fails if it leaves both Pro banners, leaves the feedback widget visible before `result`, keeps raw Tailwind hue classes (`bg-emerald-500/10`, `bg-blue-500/10`, `icon-color="blue"`), leaves healthy rows coloured green, keeps the open prose walls below the tool, or keeps the ratio sentence inline.
