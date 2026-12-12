# Visual Verification

Two paths, in order of preference: `dev-browser` (scriptable, batched), then curl-only.

## With dev-browser

Batch checks into one `dev-browser --headless` script per route. Use `snapshotForAI()` for DOM checks and screenshots for visual evaluation.

The heredoc below is unquoted so `$REVIEW_PORT` expands. Do not add JS `${...}` template literals without re-quoting and pre-computing the URL.

```bash
dev-browser --headless <<SCRIPT
const page = await browser.getPage("review");
const errors = [];
page.on("console", msg => { if (msg.type() === "error") errors.push(msg.text()); });

// 1. Desktop (1280px) light + dark (when supported)
await page.setViewportSize({ width: 1280, height: 900 });
await page.goto("http://localhost:$REVIEW_PORT/{route}");
await page.waitForLoadState("networkidle");
const snap = await page.snapshotForAI();
await saveScreenshot(await page.screenshot({ fullPage: true }), "{route}-desktop-light");

const html = await page.content();
const hasNuxtError = html.includes("nuxt-error");
const hasContent = (await page.locator("#__nuxt").all()).length > 0;

// 2. Interactive elements: click visible buttons
const clickResults = [];
for (const btn of await page.locator("button:visible").all()) {
  const text = await btn.textContent();
  await btn.click();
  await page.waitForTimeout(300);
  clickResults.push(text?.trim().slice(0, 30));
}

// 3. Desktop dark mode (skip if single-theme app)
await page.evaluate(() => document.documentElement.classList.toggle("dark"));
await page.waitForTimeout(300);
await saveScreenshot(await page.screenshot({ fullPage: true }), "{route}-desktop-dark");

// 4. Mobile (375px) dark + light
await page.setViewportSize({ width: 375, height: 812 });
await page.waitForTimeout(400);
await saveScreenshot(await page.screenshot({ fullPage: true }), "{route}-mobile-dark");
const overflows = await page.evaluate(() =>
  document.documentElement.scrollWidth > window.innerWidth
);
await page.evaluate(() => document.documentElement.classList.toggle("dark"));
await page.waitForTimeout(300);
await saveScreenshot(await page.screenshot({ fullPage: true }), "{route}-mobile-light");

console.log(JSON.stringify({
  hasNuxtError, hasContent,
  consoleErrors: errors,
  buttonsClicked: clickResults,
  mobileOverflows: overflows
}, null, 2));
SCRIPT
```

Adapt per route: forms get `page.fill()` plus submit; navigation gets route-change assertions. Translate `[C1]` criteria into assertions wherever possible.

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
dev-browser --headless <<SCRIPT
const page = await browser.getPage("a11y");
await page.goto("http://localhost:$REVIEW_PORT/{route}");
await page.waitForLoadState("networkidle");
await page.addScriptTag({ url: "https://cdn.jsdelivr.net/npm/axe-core@4/axe.min.js" });
const results = await page.evaluate(async () => {
  const r = await window.axe.run();
  return { violations: r.violations.map(v => ({ id: v.id, impact: v.impact, description: v.description, nodes: v.nodes.length })) };
});
console.log(JSON.stringify(results, null, 2));
SCRIPT
```

Any `critical` or `serious` axe violation is a FAIL.

## Without dev-browser

1. Run all mechanical checks.
2. `curl` each affected route; verify HTTP 200, expected SSR content, and clean HTML structure.
3. Note any client-side animations as unverified.

Verdict can never be `PASS` here. Flag explicitly in the report:

> Visual verification was limited to HTML/SSR inspection (no browser tools available). UNVERIFIED: interactive behavior, client-side rendering, layout at breakpoints, accessibility (contrast, focus, tab order), mobile responsiveness. Install dev-browser (`npm install -g dev-browser && dev-browser install`) for a complete review.
