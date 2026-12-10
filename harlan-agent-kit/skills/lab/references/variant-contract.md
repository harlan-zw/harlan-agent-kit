# Variant contract

Each subagent writes one self-contained Vue SFC file inside `app/lab/<slug>/variants/`.
`@harlan-zw/nuxt-lab` auto-discovers the file and hot-reloads it into `/_lab/<slug>`.

## Filename convention

- Baseline: `today.vue` (always sorts first)
- Page or component variants: `a-compact.vue`, `b-editorial.vue`, `c-dense.vue`
- Multi-piece brand variants: `1a-monolith.vue`, `1b-grid.vue`, `2a-ticker.vue`
- Shared helpers (ignored as variants): `_Helper.vue`

## Subagent brief

Paste this brief into each subagent prompt. Fill every bracketed field.

```text
You are building one UI lab variant for [product] inside the real Nuxt app.

Read these files first:
- [target component or page path]
- [DESIGN.md path, or main.css / app.config.ts]
- [app/lab/<slug>/lab.ts and app/lab/<slug>/data.ts if present]

Variant ID: [ID]
File to write: [app/lab/<slug>/variants/<filename>.vue]
Direction: [one clear, distinct hypothesis]

Existing variants (your design must differ meaningfully from these):
- [ID] [title]: [one line concept]

Rules:
- Write ONLY the single file above. Edit no other file and do not modify production components.
- Copy whatever markup or logic you need from the target component and make direct hardcoded edits.
- Use the app's real Nuxt UI components, Tailwind utilities, and design tokens.
- Make the variant as interactive as possible using local reactive Vue state. Mock any clicks, filters, toggles, drawers, or write actions locally without adding new backend endpoints or mutating real data.
- Tag every changed element with data-lab-changed="Short label" (no wrapper divs) so the workbench Changes focus ring highlights what you modified.
- If lab.ts defines states or controls, read them via `const { state, controls } = useLabState()` instead of adding custom toggle buttons.
- Keep any custom CSS inside <style scoped> so nothing leaks into other variants.
- Register variant metadata with defineOptions:
  defineOptions({
    lab: defineLabVariant({
      id: '[ID]',
      title: '[Short Name]',
      summary: '[One or two sentences explaining the concept.]',
      tradeoff: '[One honest trade-off.]',
      author: '[model or agent name]',
    }),
  })
- Use the real data from data.ts or the local dev API. Label any invented number as example data.
- Render the full design at rest (no scroll-gated opacity reveals).
- Work cleanly in both light and dark themes.
- Keep the variant file at or under 350 lines. Reuse existing _Helper.vue and data.ts fixtures; if shared extraction is needed, note it in your reply instead of editing other files.
- Avoid theme-park cosplay (retro OS chrome, anime HUDs) and fake telemetry (CH-01 tags, blinking REC dots, setInterval counters).

Reply with the file path and one line on the concept.
```
