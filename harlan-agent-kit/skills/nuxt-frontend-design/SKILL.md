---
name: nuxt-frontend-design
description: "Build or polish Nuxt UI v4+ pages and design systems. Use for landing pages, dashboards, tokens, motion, or generic-looking UX."
argument-hint: "[component/page/area]"
effort: high
license: MIT
---

# Nuxt Frontend Design

Full lifecycle frontend skill: setup, build, polish. Detects the right phase from project state.

## Worktree isolation

Before any edit, follow the [worktree isolation contract](../../references/worktree-isolation.md).

Acceptance criteria, dev server setup, browser verification, and optional review guidance live in [references/workflow.md](references/workflow.md). Read it before Phase 2 or Phase 3.

## Project State

When working in a repository checkout, run `bash "${CLAUDE_SKILL_DIR}/scripts/project-state.sh"` first and branch on its output. When reviewing or polishing a pasted snippet with no repository, skip setup detection and apply Content & Asset Rules and Phase 3 polish directly.

## Phase Detection

`$ARGUMENTS` is the text after the invocation, e.g. `/nuxt-frontend-design frost landing page` → "frost landing page". Parse it for both a theme name and an action; that example means ensure the frost theme, then build the landing page.

When running in a checkout and `IS_NUXT=false`: this skill needs a Nuxt project (`nuxt.config.ts`). Say so and stop.

| State | Phase |
|---|---|
| HAS_COLORS / HAS_THEME / HAS_GUIDELINES all false | Phase 1 (setup) |
| Mixed (some true, some false) | Phase 1 (repair a corrupted setup) |
| `$ARGUMENTS` names a theme the design system doesn't use | Phase 1 with that theme |
| Review findings need repair | Repair pass (below) |
| `$ARGUMENTS` asks for new pages | Phase 2 (build) |
| `$ARGUMENTS` asks to refine/polish, or existing pages need work | Phase 3 (polish) |
| No arguments, design system exists | Phase 3 (audit existing pages) |

**Repair pass**: read every finding from the review report or conversation. Fix each `[HARD REJECT]` and `[RUBRIC]` item at its referenced file and line, then verify the fixed behavior and adjacent views in the browser.

Phase 2 depends on a complete design system. If any of the three indicators is missing, run Phase 1 first and tell the user you are doing so.

After Phase 1, continue directly into Phase 2 when pages were requested. Build continuously in one session; do not pause between pages to split into a fresh conversation.

## Content & Asset Rules

Apply across Phase 2 and Phase 3. Review treats violations as hard rejects.

### Every Element Earns Its Place

Each visible element does one job:

- **Inform**: data the reader acts on or decides with.
- **Teach**: something the reader does not know yet and needs now.
- **Orient**: navigation, wayfinding, current location.
- **Brand**: an element the site's `DESIGN.md` registers as a brand asset.

If an element has no job, delete it. Noise is any element that fails this test.

**Text costs attention.** Every inline sentence competes with data and primary actions. Accuracy alone does not earn permanent inline space. Default to zero prose; show with visuals, layout, or direct data first.

**Progressive disclosure ladder.** Before putting text inline, push it as far down this ladder as it can go:

1. **Delete**: restates a heading, control, or adjacent visual; narrates standard UI mechanics (`"Open a group to review"`, `"The lists below show selected examples"`); fills a `description` on a self-explanatory `UiPageHeader`, `ProShellPageHeader`, or `UiCard` (`Profile`, `Appearance`, `Group`, `Site information`); stacks duplicate upgrade or Pro banners (keep one CTA per tool or view); shows feedback widgets before a tool produces a result; or repeats a fact stated elsewhere on the page (including an FAQ duplicating the section directly above).
2. **Show visually**: chart deltas, ratios, cohorts, proportions, thresholds, and status belong directly on the visual (direct-labeled bars, funnels, compact flags, or dots), not in prose captions like `"1/25 URLs..."`.
3. **Tooltip, `?` popover, disclosure, or modal**: put non-obvious metric definitions, formula notes (`clicks per impression`, `impressions-weighted`), data-scope or epistemic caveats (`"Missing query rows do not reveal their text"`, `"Counts do not establish when or why indexing changed"`), and filter cutoffs (`<30 impr hidden`, `20+ queries`, `up to 8 shown`) in `UiHelpLabel`, `UiTooltip`, or a `?` popover. Collapse long below-the-fold tool explainers (reference, troubleshooting, or framework prose blocks) behind a default-closed `UiDisclosure`.
4. **Conditional onboarding**: concise, visual first-run guidance (such as `"Why use an agent"`) earns its place only in zero or unconfigured state and hides once configured. Never leave static `"How this works"` cards or `"X vs Y"` comparison tables permanently bolted onto work or form screens.
5. **Inline (last resort)**: blocking errors, irreversible action warnings, or the single fact required to act now. State it once at the point of action; never echo it across parent, child, or sibling cards.

**Show, don't tell.** If a sentence describes what the UI does or what a visual already shows, replace the prose with direct labels, real components, real data, or a working demo. This applies to dashboards, settings, and empty states too.

**No text decoration.** These fail the test unless `DESIGN.md` registers them as brand:

- Eyebrows: a small label above a heading, or a right-aligned tag beside a heading (`.status-note` labels like `shortlist`, `5 steps`, `directory setup`).
- Subtitles, taglines, or `description` props on `UiPageHeader`, `ProShellPageHeader`, or `UiCard` when the heading and controls are self-explanatory; put caveats in `UiHelpLabel` or `UiTooltip` instead.
- Labels that restate the value ("Status: Active" becomes "Active").
- Counts or facts that do not vary ("Watching 3 of 3 sites"), or per-row boilerplate suffixes repeated inside `v-for` loops instead of stated once in a header or tooltip. For table columns, see Hierarchy in [craft-rules.md](references/craft-rules.md).
- Prose narrating ratios, cohorts (`"1/25 URLs..."`), or what an adjacent chart, diagram, meter, or control already shows; use compact visual bars, flags, or dots instead.
- Inline query-cutoff, pagination, or UI-mechanics narration, and defensive accuracy or epistemic disclaimers that belong behind `UiHelpLabel` or a `?` popover.
- Unconditional `"How this works"` or `"X vs Y"` reference cards bolted onto operational or form pages, open below-the-fold reference, troubleshooting, or framework prose walls under free tools (collapse behind default-closed `UiDisclosure`), and same-page multi-band copy echoes.
- Stacked duplicate upgrade or Pro banners (keep one CTA per tool or view), or feedback widgets visible before a tool produces a result.
- Raw Tailwind hue plates (`bg-emerald-500/10`, `bg-blue-500/10`, `iconColor="blue"`) on icons or cells; use semantic tokens (`neutral`, `primary`, `success`, `warning`, `error`, `info`) and reserve colour for negative or actionable states on dense tables (see Colour budget in [craft-rules.md](references/craft-rules.md)).
- Decorative icons beside headings, cards, or list items. A per-metric icon that encodes its data, a trend direction or a status, informs. The same constant icon on every card carries no data and fails.
- Section numbers where the order means nothing.
- Metadata lines joined with "·" that nobody acts on.

If a section reads flat after removal, fix it with separation, scale, or layout. Do not add the decoration back. Sanctioned replacements: a data line below the heading, a hairline with a directional action, numbering where order is real, emphasis on one lead item.

**Start with less.** Build the first version with the fewest elements. Each addition names its job. Never pad with placeholder sections, dummy stats, filler copy, icon grids, or logo bars. Ask before you add content the contract did not name.

**Subtraction pass.** Before finishing, list each visible element with its job, and audit every remaining sentence against the Progressive Disclosure Ladder. Delete or move every line that does not earn inline space. Show before and after screenshots when polishing an existing view.

### AI Slop Ban List

Hard rejections unless the user explicitly asked for them:

- Aggressive gradient backgrounds (purple/blue hero gradients, full-page meshes)
- Cards with a coloured left-border accent stripe
- Illustrations drawn inline with SVG shapes (use a real asset or a labelled placeholder)
- Emoji in UI copy unless the brand system registers emoji as a token
- Generic stat blocks ("10M+ users, 99.9% uptime, 24/7 support")
- Overused sans stacks: Inter, Roboto, Open Sans, Lato, Montserrat, Arial, or bare `system-ui` / `sans-serif`
- Cliché SaaS serifs (Fraunces, Playfair, DM Serif) tacked onto generic sans body copy as decoration; allowed only in themes genuinely committed to editorial or literary craft (`kinetic-paper`, `flow`, `monograph`)
- Theme-park cosplay: retro OS windows, anime HUD overlays, or game-console chrome wrapping a standard web app
- Fake telemetry: decorative `CH-01` tags, blinking `REC` dots, or `setInterval` counters unconnected to live data
- Stickers or badges pasted over headlines or body copy
- Artificial load stalls: fake splash screens, timed spinners, or synthetic delays on static views
- Mixed design systems on one screen: unbridged theme tokens, raw library embeds, or mismatched surfaces side by side

### Placeholder Over Fake

A labelled placeholder beats a bad attempt at the real thing (for internal tools, dashboards, and prototypes; landing pages require real demos and named logos unless real assets do not exist yet):

- Missing hero image: neutral block reading `600×400 hero image`
- Missing avatars: `https://api.dicebear.com/9.x/initials/svg?seed={name}` or `https://ui-avatars.com/api/?name={name}`
- Missing product screenshots: solid block at real aspect ratio with a short label
- Missing logos: `https://logo.clearbit.com/{domain}` for real brands, otherwise a labelled box

Never leave broken `<img>` tags or unstyled fallback boxes.

### Visual Asset Hygiene

- Open generated rasters at full size; reject baked-in text, watermarks, cut-off edges, or visible seam boxes.
- Keep one visual world across every illustration, mascot, and pose on the site.
- Build brand marks and logos as true vector SVG paths, never rasterized bitmaps wrapped in `<svg>`.
- Test transparent cutouts and alpha seams on both light and dark surfaces before commit.

### Minimum Scales

Verify these criteria on every built page.

- Body copy ≥ 16px; never below 14px
- Mobile tap targets ≥ 44×44px (buttons, links, icon triggers, form controls)
- Form input height ≥ 40px desktop, ≥ 44px mobile
- Contrast: WCAG AA for all text against its background

---

## Phase 1: Design System Setup

Establish the visual foundation. Needed when no design system exists or a new theme is requested.

### Design Philosophy

Commit to an aesthetic direction that serves the content before coding. Define one design principle as a tradeoff statement: "We prioritize X over Y" (e.g. "readability over visual impact", "tactile depth over minimalism"). Record it in `DESIGN.md`.

### What to set up

1. **Color palette**: primary, neutral, accent via `app.config.ts`
2. **Typography**: font selection, registration via Nuxt Fonts, `--font-*` in `@theme`
3. **Icon system**: collection matching the aesthetic via `@nuxt/icon`
4. **Semantic overrides**: `--ui-bg`, `--ui-text`, `--ui-radius` for light/dark
5. **Component theming**: global overrides via `app.config.ts` slots/variants
6. **Extended colors**: registering custom theme colors in `nuxt.config.ts`

**Override, don't invent.** Override Nuxt UI tokens (`bg-muted`, `text-default`, `--ui-bg`, `--ui-radius`) and Tailwind utilities in `app.config.ts` and `main.css` instead of defining generic duplicates (`--shadow-soft`, `--radius-card`). Theme signature tokens Tailwind cannot express (`--shadow-brutal`, `--shadow-clay`, `--shadow-paper`, `--shadow-glass`, mesh/glow variables) are the only exception.

### Setup References

- [design-system.md](references/design-system.md): full setup guide (colors, fonts, tokens, component theming)
- [themes/{name}.md](references/themes/): complete theme implementation files

Available themes: frost, clay, blueprint, nebula, zen, neon, teenage-engineering, kinetic-paper, flow, devtool, monograph (the live list is injected above).

Read exactly one theme file: `${CLAUDE_SKILL_DIR}/references/themes/{chosen-theme}.md`. Reading several for comparison burns context without improving the choice. With no theme specified, default to `frost` for dark mode projects and `zen` for light mode; ask only when the choice is genuinely ambiguous.

### After Setup: Emit DESIGN.md

Emit `DESIGN.md` at the project root after writing `app.config.ts`, `main.css`, and `nuxt.config.ts`:

1. **Collision guard**: if `DESIGN.md` exists, ask before overwriting. Offer to merge (keeping the decisions log) or abort.
2. Read the template: [templates/DESIGN.md](templates/DESIGN.md)
3. **YAML front matter**: the chosen theme file already carries a DESIGN.md-compatible YAML block. Copy it, then apply user-specific customisations (brand name, swapped primary hex, additional registered colours, extra component surfaces). Prefer token refs (`{colors.primary}`, `{rounded.md}`) over restating hex/px values.
4. **Prose sections**: fill every section below the front matter from the decisions just made, no placeholders.
5. Write to `DESIGN.md` at the project root.
6. **Verify placeholders removed**: `grep -cE '\{\{|TODO|placeholder' DESIGN.md` returns 0. (Single-brace `{colors.primary}` token refs are legitimate and stay.)
7. **Verify tokens lint**: run `pnpm dlx @google/design.md lint DESIGN.md` without hiding stderr or piping away its exit status. Require a successful exit and zero reported errors. If the linter crashes, preserve the diagnostic and repair its input before retrying. For `raw.match is not a function`, quote floats and convert `rgba()` values to 8-digit hex. Record intentional button-primary contrast tradeoffs in `docs/design-decisions.md`.
8. **Verify budget**: `DESIGN.md` is at or under 300 lines, and every section is at or under 40. The caps and the audit live in the [root docs contract](../../references/root-docs.md#size-budgets).

Modifying an existing design system: update `DESIGN.md` in place.

`DESIGN.md` binds [craft-rules.md](references/craft-rules.md) to the project's components. It never restates those rules.

### After Setup: COPY.md is the other half

`DESIGN.md` owns pixels; `COPY.md` owns user-visible strings. After emitting `DESIGN.md`, check for `COPY.md` at the project root:

- If the project has user-visible strings and no `COPY.md`, say so and offer to run the installed Brundlefly `copywriting` Skill `init` workflow. Never create `COPY.md` from this skill.
- When `COPY.md` exists, read it before writing any string, and keep `DESIGN.md`'s Voice section as one line pointing at `COPY.md`.

### Setup Recovery

Fix config or build errors before moving to Phase 2. Verify all three indicators pass (`colors:` in `app.config.ts`, `@theme` in `main.css`, `DESIGN.md` with zero placeholders) before continuing.

### Setup Gotchas

- **Button visibility**: set `colors.primary` and `button.defaultVariants.variant: 'solid'` in `app.config.ts` for primary CTAs; use `ghost` or `outline` for secondary controls (see [components/feedback.md](references/components/feedback.md)).
- **No fake UI**: wire up anything that looks interactive.

---

## Phase 2: Build Pages

Compose pages and UI patterns with Nuxt UI v4+. Requires a design system.

Follow the dev server setup and browser verification steps in [references/workflow.md](references/workflow.md).

### Read the Foundation

If not already in context from Phase 1:

1. Read the `DESIGN.md` core.
2. Read the topic file its load map names for the layer you work in. Skip the others.
3. Read `COPY.md`.
4. Grep `GLOSSARY.md` for each noun you will render. Do not read it whole.
5. Open `main.css`, `app.config.ts` or `nuxt.config.ts` only to look up a token you need.

Pull nouns from `GLOSSARY.md` and surrounding copy from `COPY.md`; never invent either inline. Use semantic tokens, fonts, and component overrides; never hardcode colors, shadows, or radii bypassing the design system.

### Build References

Load only the reference matching what you are building; pull the next one when you reach a new component type.

| Building… | Reference |
|-------------|-----------|
| Landing / marketing page | [pages/landing.md](references/pages/landing.md) |
| Dashboard / admin | [pages/dashboard.md](references/pages/dashboard.md) |
| Forms | [components/forms.md](references/components/forms.md) |
| Data tables | [components/tables.md](references/components/tables.md) |
| Navigation | [components/navigation.md](references/components/navigation.md) |
| Feedback / overlays | [components/feedback.md](references/components/feedback.md) |
| Charts, dashboards, sparklines, stat cards | [polish/data-viz.md](references/polish/data-viz.md) |
| Lists, tables, async states, custom CSS classes | [craft-rules.md](references/craft-rules.md) |

### When The User Asks For Variations

Vary each option across at least three axes: **scale** (48px vs 96px vs 144px), **fill vs outline**, **layout structure** (stacked, split, asymmetric), **visual rhythm**, **type treatment**, **texture/layering**, or **density**. Start option 1 by the book, then escalate each next option on 1 to 2 axes (never swap only accent color). Expose variations via routes (`/pages/index-a.vue`) or `?variant=` query params for in-tab A/B switching.

### Build Gotchas

Framework traps that grep won't reveal:

- **v4 component renames**: `ButtonGroup` → `UFieldGroup`, `PageMarquee` → `UMarquee`. Old names silently render nothing.
- **`UPageHero` needs a parent section**: wrap in `UPageSection` or a max-width container.
- **Form validation timing**: `UForm` with Zod validates on blur by default. `validate-on="input"` for inline.
- **`UTable` empty state**: without an explicit `empty` slot, an empty table shows nothing.
- **SSR boundary**: wrap client-only animations in `ClientOnly`, not entire page sections.
- **Component locality**: a new `app/components/Foo.vue` claims app-wide ownership (global auto-import, rename blast radius, collision risk). Default to colocating as `_Foo.vue` next to its page; the `_` prefix opts out of auto-import. Promote to `app/components/` once ≥2 unrelated features consume it. Review hard-rejects single-caller globals.

Review's hard rejection list is the authoritative rubric; see `/nuxt-frontend-review`.

---

## Phase 3: Polish

Refine existing interfaces against the project's own design system, not generic best practices. If `$ARGUMENTS` names an area (typography, motion, color), go straight to that reference.

Read the foundation files from Phase 2 if they aren't in context.

### Audit Foundation Tokens

Missing tokens cause inconsistency downstream. Fix gaps before elevating.

| Token category | Where defined | What to check |
|----------------|---------------|---------------|
| Colors | `app.config.ts` `colors` | `primary` and `neutral` set? Additional theme colors registered? |
| Fonts | `@theme` `--font-*` | At least `--font-sans`? Display/mono if used? |
| Semantic overrides | `:root` / `.dark` `--ui-*` | `--ui-bg`, `--ui-text`, `--ui-border` customized? |
| Component overrides | `app.config.ts` `ui.*` | Key components themed? `defaultVariants` set? |
| Unnecessary tokens | `@theme` | Custom tokens duplicating Tailwind builtins or `--ui-*`? Remove and use the existing token. |

### Observe Before Changing

Read 2 to 3 key `.vue` files and state the current visual voice in one sentence (copy tone, surface/card treatment, density, hover/focus, motion, section rhythm). Do not polish until you can state that voice.

### Audit Consistency

Review's mechanical checks are the authoritative list (hardcoded hex/rgb, `slate-`/`gray-`/`zinc-`/`stone-` outside the configured neutral, `bg-white`/`text-black`, banned font families, custom `@theme` tokens duplicating `--ui-*`). See `harlan-agent-kit:nuxt-frontend-review` -> `references/mechanical-checks.md`. Fix hits before finishing; review checks the same patterns.

Lead with the class-token inventory, the same command review runs:

```bash
pnpm dlx @ripast/cli css-class-scan --glob 'app/**' --sort count-desc --json
```

Look for:
- **Synonym clusters**: `bg-gray-100` + `bg-slate-100` + `bg-zinc-100` all filling one semantic role (`bg-muted`). Each cluster is a conformity fix.
- **One-off tokens** (count = 1): usually a hand-tuned value that should map to a token.
- **Low-count spellings near a high-count one**: drift from the canonical class.

With an obvious token map, apply it via `ripast css-class-rename --map tokens.json --apply` (dry-run first) rather than hand-editing call sites.

Beyond the mechanical list: inconsistent shadow/radius choices across similar components (pick one per component type in `app.config.ts`), inline `style=`, raw HTML where a Nuxt UI component exists, and anything in `DESIGN.md` the implementation contradicts.

### Audit Confirmation

Present findings before changing anything:

```
**Audit findings:**

Token issues (will fix):
1. Hardcoded `bg-slate-100` in HeroSection.vue:42 → should use `bg-muted`

Aesthetic observations (need your input):
2. Hero text feels small for a landing page → increase size? [intentional / fix]
3. Cards all use identical treatment → add hierarchy? [intentional / fix]
```

- Token and consistency violations are objectively wrong per the design system: present as "will fix".
- Aesthetic judgments (sizing, hierarchy, rhythm, visual weight) need user input. Do not assume they are problems.
- Read the decisions log first: `docs/design-decisions.md`, or `## Design Decisions` in `DESIGN.md` if the repo has not split. Anything already ruled on is settled; present only new observations. If all of them are covered, fix the token issues and move to Elevate.
- Wait for the user to mark each aesthetic item "intentional" or "fix".

After confirmation, append each "intentional" choice to `docs/design-decisions.md` with a date. If it changes a standing rule, edit that rule in `DESIGN.md` in one sentence. Never add dated text to `DESIGN.md`. Follow the [root docs budgets](../../references/root-docs.md#size-budgets).

Fix only approved items.

### Elevate

Once foundation and consistency are solid and the audit is confirmed. Read by symptom:

| Symptom | Reference |
|---------|-----------|
| Feels flat/static | [polish/interactions.md](references/polish/interactions.md) |
| No entrance animations | [polish/motion.md](references/polish/motion.md) |
| Typography feels generic | [polish/typography.md](references/polish/typography.md) |
| Layout cramped or boring | [polish/spatial.md](references/polish/spatial.md) |
| Colors dull or inconsistent | [polish/color.md](references/polish/color.md) |
| Not responsive enough | [polish/responsive.md](references/polish/responsive.md) |
| Copy unclear or generic | [polish/ux-writing.md](references/polish/ux-writing.md) |
| Reaching for JS/custom tokens for native CSS work | [polish/css-toolkit.md](references/polish/css-toolkit.md) |
| Chart/dashboard noisy, dishonest, or low data-ink | [polish/data-viz.md](references/polish/data-viz.md) |

For "make it better" or "polish everything": start with `interactions.md` + `motion.md` + `color.md` (highest impact), add `spatial.md`, `typography.md`, `responsive.md`, `ux-writing.md` only where the audit found issues, and consult `css-toolkit.md` whenever you are about to invent a token, add a JS scroll observer, or hand-code a popover, since the native CSS equivalent is usually one line.

### Verify the Finished Result

Follow the dev server log check, browser verification, and optional review rules in [references/workflow.md](references/workflow.md).

### Polish Rules

- Preserve distinctive working patterns ("same product, elevated execution"); refine instead of replacing wholesale.
- Polish only what exists; adding features is scope creep.
- Pick 1 to 2 areas to elevate and leave the rest alone; over-polishing kills distinctiveness.

### Polish Gotchas

- **Motion-v SSR hydration**: wrap entrance animations in `ClientOnly` or trigger in `onMounted`
- **OKLCH browser support**: add `@supports` fallbacks for older Safari
- **Font loading flash**: register fonts via Nuxt Fonts, not CSS `@import`
- **Container queries**: set `container-type: inline-size` on the parent
- **No refactoring while polishing**: keep polish focused on visual refinement

---

## Reka UI

For components Nuxt UI doesn't cover, or where it is too prescriptive, use [Reka UI](https://reka-ui.com/docs/overview/installation): unstyled, accessible Vue primitives you style with Tailwind.
