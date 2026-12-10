# Visual Verification

Two paths, in order of preference: `dev-browser` (scriptable, batched), then curl-only.

## With dev-browser

Batch checks into one `dev-browser --headless` script per route. Use `snapshotForAI()` for DOM checks and screenshots for visual evaluation.

Validate `$REVIEW_PORT` and pass the route as JSON data so both heredoc delimiters stay quoted (`<<'SCRIPT'`) and shell characters in a route can never execute commands:

```bash
[[ "$REVIEW_PORT" =~ ^[0-9]+$ ]] || { echo "Invalid REVIEW_PORT"; exit 1; }
mkdir -p ~/.dev-browser/tmp
jq -n --arg port "$REVIEW_PORT" --arg route "${REVIEW_ROUTE#/}" --arg slug "${REVIEW_SLUG:-route}" \
  '{ url: ("http://localhost:" + $port + "/" + $route), slug: $slug }' > ~/.dev-browser/tmp/review-target.json

dev-browser --headless <<'SCRIPT'
const { url, slug } = JSON.parse(await readFile("review-target.json"));
const page = await browser.getPage("review");
const errors = [];
page.on("console", msg => { if (msg.type() === "error") errors.push(msg.text()); });

async function setTheme(mode) {
  await page.evaluate((m) => {
    document.documentElement.classList.remove("light", "dark");
    document.documentElement.classList.add(m);
  }, mode);
  await page.waitForTimeout(300);
}

// 1. Capture initial state across viewports and themes BEFORE interactive clicks mutate DOM
await page.setViewportSize({ width: 1280, height: 900 });
await page.goto(url);
await page.waitForLoadState("networkidle");
const snap = await page.snapshotForAI();
const html = await page.content();
const hasNuxtError = html.includes("nuxt-error");
const hasContent = (await page.locator("#__nuxt").all()).length > 0;

// Capture each supported theme explicitly (omit unsupported mode on single-theme apps)
await setTheme("light");
await saveScreenshot(await page.screenshot({ fullPage: true }), `${slug}-desktop-light`);
await setTheme("dark");
await saveScreenshot(await page.screenshot({ fullPage: true }), `${slug}-desktop-dark`);

// Mobile (375px) screenshots + horizontal overflow check in each supported theme
await page.setViewportSize({ width: 375, height: 812 });
await page.waitForTimeout(400);
await setTheme("dark");
await saveScreenshot(await page.screenshot({ fullPage: true }), `${slug}-mobile-dark`);
const mobileOverflowDark = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
await setTheme("light");
await saveScreenshot(await page.screenshot({ fullPage: true }), `${slug}-mobile-light`);
const mobileOverflowLight = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);

// 2. Interactive checks after initial-state captures complete
await page.setViewportSize({ width: 1280, height: 900 });
const clickResults = [];
for (const btn of await page.locator("button:visible").all()) {
  const text = await btn.textContent();
  await btn.click();
  await page.waitForTimeout(300);
  clickResults.push(text?.trim().slice(0, 30));
}

console.log(JSON.stringify({
  hasNuxtError, hasContent,
  consoleErrors: errors,
  buttonsClicked: clickResults,
  mobileOverflowLight,
  mobileOverflowDark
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

## Accessibility

```bash
dev-browser --headless <<'SCRIPT'
const { url } = JSON.parse(await readFile("review-target.json"));
const page = await browser.getPage("a11y");
await page.goto(url);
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
