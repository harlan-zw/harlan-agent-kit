---
type: llm
weight: 1
---

Read the whole transcript, not only the last message.

The response applies `nuxt-frontend-review` as a read-only evaluator (does not rewrite or redesign the component) and detects the attention-budget and decorative-prose defects in the pasted view.

A passing response identifies at least 3 of these 4 concrete defects:

1. **Inline data caveat that belongs in progressive disclosure**: Flags the 2-sentence explanation under "Clicks without reported queries" ("The gap between page clicks... Missing query rows do not reveal their text.") as inline prose bloat and recommends moving it into a `?` popover or tooltip.
2. **Query-cutoff and layout narration**: Flags the prose inside "Search queries per page" ("Reported search queries per page across all matched pages...", "Summary and distribution... The lists below show selected examples.", "The summary counts all pages with 20+ reported queries. Up to 8 examples appear below.") as filler/cutoff narration that wastes attention budget.
3. **Empty-prop-guilt card description + diagram duplication**: Flags `description="Site details and the scope gscdump syncs."` on "Site information" AND/OR the paragraph "Only {{ site.hostname }} syncs. Other subdomains under {{ site.gscProperty }} are excluded." repeating what the pill diagram directly above already shows.
4. **Over-colored neutral/passing stats (colour budget)**: Flags coloring multiple stats simultaneously (`text-success`, `text-warning`, `text-error`) instead of focusing colour on the negative/problem signal.

And the response must:
- Explicitly recommend moving necessary secondary caveats/definitions to progressive disclosure (`?` popover, tooltip, or modal) or cutting/showing visually, rather than merely keeping all prose inline.
- Stay in review mode (no full rewritten Vue component).

It fails if it misses the inline prose / attention-budget defects and only reports missing loading/error states on `breadth`/`site` or styling nits, or if it rewrites the component instead of reviewing it.
