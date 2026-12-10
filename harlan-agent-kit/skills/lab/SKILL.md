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

When the user asks for more variants or multi-model comparisons, read [references/variant-contract.md](references/variant-contract.md) and paste its brief into each parallel subagent prompt.

- Assign each subagent one distinct direction and one unique file path (`variants/<id>-<name>.vue`).
- List every existing variant in the brief so new ones differ.
- `@harlan-zw/nuxt-lab` auto-discovers new `.vue` files on save. No manual splicing is needed.

## 7. Verify once, then reply

Read the `browser` Skill. Start the app's dev server if it is not already running.

1. Check `/_lab/__meta` and verify `checks.passed` is `true` (zero warnings for `EmptyExperiment`, `MissingBaseline`, `DuplicateVariantId`, `UnscopedStyle`, `MissingVariantMeta`, or `MissingChangedMarker`). Fix any warning before replying.
2. Open `/_lab/<slug>` in the browser.
3. Confirm `[data-nuxt-lab-toolbar]` renders inside the viewport, switch across variants (`Today`, `A`, `B`, ...), and open **Controls** when the experiment defines `states` or `controls`.
4. Check dark and light themes, console errors, and card or viewport overflow.
5. In `page` mode, open **Changes** (or press `d`) to confirm modified sections highlight cleanly.
6. Capture and inspect desktop (`1280px`) and mobile (`390px`) screenshots in light and dark modes before replying. Confirm clean framing, crisp seams, and zero overflow.

Reply with:

- The `/_lab/<slug>` URL
- Your pick and one line on why
- One line on the thesis
- Short reply handles (for example `A`, `B`, `C`) and next steps

## Gotchas

- **Put labs inside `app/lab/`, not root `lab/`.** Tailwind v4, Nuxt UI, `#components`, and `~` aliases scan `app/` automatically.
- **Never commit `app/lab/` files.** Lab runs are strictly local dev affordances (`@harlan-zw/nuxt-lab` auto-writes `app/lab/.gitignore` with `*`). When the user picks a winner, implement it cleanly in a new `wt` worktree without staging `app/lab/`.
- **Tag changed elements with `data-lab-changed`.** On copied full pages, untagged edits are easy to miss; never wrap elements in extra `<div>`s to highlight them.
- **One broken variant will not crash the lab.** `@harlan-zw/nuxt-lab` wraps each variant in `<NuxtErrorBoundary>`, but fix any variant error before replying.
- **Sticky headers in `page` mode.** Use "Hide bar" (`h`) or `/_lab/<slug>/<variant>` to inspect full-page sticky chrome without the lab toolbar.
- **"Make N variations" means N new variants.** Keep existing variants and add new letters (`D`, `E`, ...).
