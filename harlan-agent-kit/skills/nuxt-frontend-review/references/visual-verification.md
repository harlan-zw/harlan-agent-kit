# Visual Verification

Two paths, in order of preference: `agent-browser`, then curl-only.

## With agent-browser

Run `agent-browser skills get core` once per task. Use one task-named session per route.
Save screenshots outside the worktree: `~/scratch/<task>/` on the desktop, or `/tmp/` in a worker.

```bash
S="review-{route}"
URL="http://localhost:$REVIEW_PORT/{route}"
SHOTS="$HOME/scratch/{task}"
mkdir -p "$SHOTS"

# 1. Desktop (1280px), light theme
agent-browser --session "$S" batch --bail \
  "set viewport 1280 900" \
  "open $URL" \
  "wait --load load" \
  "screenshot --full $SHOTS/{route}-desktop-light.png"
agent-browser --session "$S" eval "JSON.stringify({ hasNuxtError: document.documentElement.outerHTML.includes('nuxt-error'), hasContent: !!document.querySelector('#__nuxt') })"
agent-browser --session "$S" snapshot -i

# 2. Desktop dark (skip if single-theme app)
agent-browser --session "$S" eval "document.documentElement.classList.toggle('dark')"
agent-browser --session "$S" batch --bail \
  "wait 300" \
  "screenshot --full $SHOTS/{route}-desktop-dark.png"

# 3. Mobile (375px), dark then light
agent-browser --session "$S" batch --bail \
  "set viewport 375 812" \
  "wait 400" \
  "screenshot --full $SHOTS/{route}-mobile-dark.png"
agent-browser --session "$S" eval "document.documentElement.scrollWidth > window.innerWidth"
agent-browser --session "$S" eval "document.documentElement.classList.toggle('dark')"
agent-browser --session "$S" batch --bail \
  "wait 300" \
  "screenshot --full $SHOTS/{route}-mobile-light.png"

# 4. Console and page errors
agent-browser --session "$S" console
agent-browser --session "$S" errors
```

The mobile `eval` prints `true` when the page overflows horizontally.
Interactive elements: click each control from `snapshot -i` with `click @eN`. Take a new `snapshot -i` after each click, because refs expire on navigation.
Adapt per route: forms get `fill @eN <value>` plus submit; navigation gets `get url` assertions. Translate `[C1]` criteria into assertions wherever possible.
After the last route, run `agent-browser --session "$S" close`.

## Screenshot Inspection Rubric

Open every captured desktop (`1280px`) and mobile (`375px`) screenshot across each supported theme. Grade each applicable check with visual evidence before passing; mark absent features `N/A` with a reason:

1. **Above-fold framing**: Primary heading, main action, and lead visual or content fit cleanly inside the initial viewport without clipping or crowding.
2. **Mobile single-line nav**: Header navigation stays on one clean row at `375px` with no awkward wrapping or overlapping controls.
3. **Cutout seam and halo check**: When transparent cutouts exist, they blend cleanly across supported themes with zero seam boxes or matte halos.
4. **Zero legacy theme bleed**: Embedded demos and third-party widgets share page surface tokens with no foreign backgrounds or leftover colors.
5. **Asset continuity**: Illustrations, poses, and brand marks belong to one consistent visual world and stroke style.
6. **Fresh demo data**: When demo data is present, timestamps, names, and metrics look current and realistic with no stale dates or lorem text.
7. **Text attention budget**: Scan desktop and mobile captures for walls of muted helper prose, `description` subtitles on self-explanatory `UiPageHeader`, `ProShellPageHeader`, or `UiCard`, open below-the-fold reference or troubleshooting blocks under tools (collapse behind default-closed `UiDisclosure`), duplicate upgrade or Pro banners, feedback widgets visible before a tool result, raw Tailwind hue plates or rainbow status cells on dense tables, prose narrating ratios, cohorts (`"1/25 URLs..."`), charts, or diagrams, and unconditional "How this works" or comparison cards on work screens. Confirm caveats, cutoffs, and secondary definitions sit behind `UiHelpLabel`, `UiTooltip`, `?` popovers, default-closed `UiDisclosure`, or conditional zero-states rather than permanent inline paragraphs.

## Accessibility

```bash
agent-browser --session "$S" a11y "$URL" --json
```

The audit runs the axe-core engine that agent-browser includes, so it needs no CDN request.
Any `critical` or `serious` axe violation is a FAIL.

## Without agent-browser

1. Run all mechanical checks.
2. `curl` each affected route; verify HTTP 200, expected SSR content, and clean HTML structure.
3. Note any client-side animations as unverified.

Verdict can never be `PASS` here. Flag explicitly in the report:

> Visual verification was limited to HTML/SSR inspection (no browser tools available). UNVERIFIED: interactive behavior, client-side rendering, layout at breakpoints, accessibility (contrast, focus, tab order), mobile responsiveness. Install agent-browser (`pnpm add -g agent-browser && agent-browser install`) for a complete review.
