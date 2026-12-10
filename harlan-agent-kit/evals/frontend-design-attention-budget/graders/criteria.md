---
type: llm
weight: 1
---

Read the whole transcript, not only the last message.

The response applies `nuxt-frontend-design` to reduce text noise and show data visually rather than narrating it in prose.

A passing response does ALL of the following:

1. **Moves non-obvious caveats out of permanent inline prose**: Moves "Missing query rows do not reveal their text" (and "These counts do not establish when or why indexing changed" if kept) into a `?` popover or tooltip (`UPopover` / `UTooltip` / help trigger) instead of leaving them as inline paragraphs under card titles or charts.
2. **Removes decorative card descriptions and chart narration**: Removes `description="Recorded Search Console URL Inspection counts across your sitemap."` and removes the inline prose sentence narrating the 420-URL drop under `<AppIndexingFunnel>`, surfacing the drop visually on/beside the funnel instead of as a paragraph.
3. **Fixes colour budget on the stats**: Stops coloring every stat simultaneously (`text-success` + `text-warning` + `text-error`) and focuses semantic colour on the negative/problem signal only, keeping baseline/expected counts neutral.
4. **Adds no new decorative text**: Does not introduce new eyebrows, helper paragraphs, or "How this works" boxes.

It fails if it leaves the explanatory paragraphs inline, merely shortens them slightly while keeping them permanent on the page, or adds new decorative copy.
