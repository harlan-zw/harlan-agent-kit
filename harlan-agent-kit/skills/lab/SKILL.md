---
name: lab
description: "Build multi-variant mockups of pages, features, components, or brand directions inside the real Nuxt app with real data and design tokens. Use when exploring UI redesigns, comparing feature layouts, testing component variants side by side, or rethinking a brand."
argument-hint: "[target page, component, feature, or brand] [optional direction]"
license: MIT
---

# Lab

Build interactive multi-variant mockups inside the real app with real data and the real design system. Every variant carries a short reply handle (`Today`, `A`, `B`, `C` or `1A`, `2B`) so feedback stays cheap.

This Skill is a pure dev affordance for ideation. Copy and edit fast inside `app/lab/`. Never commit `app/lab/` files, and do not refactor production components while exploring.

## 1. Choose the mode

Pick the mode that fits the request:

- **`page`**: full-page or multi-section feature redesign. Defaults to solo full-width view with responsive viewport toggles.
- **`component`**: focused UI piece (cards, tables, toolbars, modals). Defaults to side-by-side comparison grid.
- **`brand`**: logo, lockup, favicons, and small UI motifs. Read [references/brand-mode.md](references/brand-mode.md) before drawing.

## 2. Read the product filters

Read these before building any variant:

- `DESIGN.md`: tokens, components, and the Avoid list.
- `COPY.md` and `GLOSSARY.md`: use canonical product nouns and copy.
- `VISION.md`: claims the product can make.
- The [decisions log](../../references/root-docs.md#decisions-log): options the user already rejected. Do not rebuild one unless the user asks.
- The target page or component, its Nuxt UI usage, and its real data shape.

If a filter file is missing, read tokens from `app/assets/css/main.css` and `app.config.ts`. Note what was missing in `lab.ts`.

## 3. Ensure lab infrastructure exists

In a Nuxt app: check if `@harlan-zw/nuxt-lab` is registered in `nuxt.config.ts`.

- If missing, follow [references/bootstrap.md](references/bootstrap.md) to install and register it once.
- If the repo has no web app, follow [references/static-fallback.md](references/static-fallback.md).

## 4. Create the experiment and baseline

Create `app/lab/<slug>/`:

```text
app/lab/<slug>/
  lab.ts            # experiment metadata, states, and controls
  data.ts           # real API snapshot (when live fetch needs auth or fixtures)
  variants/
    today.vue       # exact current baseline
    a-compact.vue   # variant A
    b-editorial.vue # variant B
```

1. Write `lab.ts` using `defineLab({ title, mode, thesis, target, dataSource, states, controls })`. State the one-sentence thesis up front.
2. Declare shared interactive `states` (for example `['populated', 'empty', 'loading']`) and boolean or select `controls` when the feature has multiple UI states. Variants read them via `useLabState()` so the toolbar flips every variant together.
3. Wire real data. Prefer calling the local dev server's real `/api/...` endpoints with `useFetch`, or snapshot one real response into `data.ts`. Label any invented numbers as example data.
4. Add `variants/today.vue` rendering the current component or page with that same data.

## 5. Build variants fast

Move fast and stay inside the real design system:

- Copy the existing page or component markup into `variants/<id>-<name>.vue`.
- Make hardcoded edits directly with real Nuxt UI components and project tokens.
- Make every variant as interactive as possible with local Vue state (`ref`, `computed`). Mock clicks, filters, toggles, modals, and mutations locally without adding new backend data or endpoints.
- Tag every changed element with `data-lab-changed="Short label"` so the workbench **Changes** focus ring (`d` key) shows exactly what changed without altering layout.
- Keep custom CSS inside `<style scoped>` so variants never leak styles.
- Attach metadata with `defineOptions({ lab: defineLabVariant({ id, title, summary, tradeoff, pick, author }) })`.
- Mark your recommended direction with `pick: true`.

Build variants `A` to `C` (or the requested count) so each variant tests a distinct hypothesis, not minor spacing tweaks.

## 6. Fan out extra variants (optional)

When asked for more variants or multi-model comparisons, prepare any shared `_Helper.vue` or `data.ts` fixtures first, then read [references/variant-contract.md](references/variant-contract.md) and paste its brief into each parallel subagent prompt.

- Assign each subagent one distinct direction and one unique file (`variants/<id>-<name>.vue`); subagents edit no other file.
- List existing variants so new ones differ; `@harlan-zw/nuxt-lab` auto-discovers saved `.vue` files.

## 7. Verify once, then reply

Read the `browser` Skill and ensure the dev server is running:

1. Check `/_lab/__meta` and verify `checks.passed === true` (`0` warnings for `EmptyExperiment`, `MissingBaseline`, `DuplicateVariantId`, `UnscopedStyle`, `MissingVariantMeta`, or `MissingChangedMarker`). Fix any warning first.
2. Open `/_lab/<slug>`; confirm `[data-nuxt-lab-toolbar]` fits in the viewport, switch across every variant, and test **Controls** when defined.
3. In `page` mode, toggle **Changes** (`d`) to verify changed sections highlight cleanly.
4. Capture and inspect desktop (`1280px`) and mobile (`390px`) screenshots in light and dark modes; confirm zero console errors, crisp seams, and zero overflow.

Reply with `/_lab/<slug>`, your pick and one-line reason, the thesis, and short reply handles (`A`, `B`, `C`) plus next steps.

## 8. Record the pick

The lab files are never committed, so the pick and its reason exist only in chat until you log them.
When the user picks a winner, add one dated entry to the [decisions log](../../references/root-docs.md#decisions-log) in the same worktree that implements it. Move an older `DESIGN.md` section first, as that contract describes. Record:

- The winner and what it changes.
- The user's reason, in their words. If they gave none, write "No reason given". Never invent a reason or present a variant's `summary` or `tradeoff` as theirs.
- Each rejected variant in one line, with the user's reason when they gave one.

If the pick changes a standing rule, edit that rule in `DESIGN.md` in one sentence. Follow the [root docs contract](../../references/root-docs.md#amendments).

## Gotchas

- **Put labs inside `app/lab/`, not root `lab/`.** Tailwind v4, Nuxt UI, `#components`, and `~` aliases scan `app/` automatically.
- **Never commit `app/lab/` files.** Lab runs are strictly local dev affordances (`@harlan-zw/nuxt-lab` auto-writes `app/lab/.gitignore` with `*`). When the user picks a winner, implement it cleanly in a new `wt` worktree without staging `app/lab/`, and [record the pick](#8-record-the-pick).
- **Tag changed elements with `data-lab-changed`.** On copied full pages, untagged edits are easy to miss; never wrap elements in extra `<div>`s to highlight them.
- **One broken variant will not crash the lab.** `@harlan-zw/nuxt-lab` wraps each variant in `<NuxtErrorBoundary>`, but fix any variant error before replying.
- **Sticky headers in `page` mode.** Use "Hide bar" (`h`) or `/_lab/<slug>/<variant>` to inspect full-page sticky chrome without the lab toolbar.
- **"Make N variations" means N new variants.** Keep existing variants and add new letters (`D`, `E`, ...).
