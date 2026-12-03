---
name: overserve
description: "Run an end-to-end active-user overserve audit for nuxtseo.com, gscdump.com, or requestindexing.com. Combines read-only account inventory, inferred user persona, a blind impersonated walkthrough subagent, and an independent live-site crawl subagent to surface product defects, gaps, and customer wins."
license: MIT
---

# Overserve

Audit one active customer end to end on `nuxtseo.com`, `gscdump.com`, or `requestindexing.com`.
Find product defects, missing capabilities, UX trust leaks, and customer SEO wins.
Fix fleet-wide product bugs before moving to the next customer.

Before browser work, read [browser](../browser/SKILL.md).
Before drafting customer mail, read [email-usage](../email-usage/SKILL.md).

## Architecture

Split **objective collection** (deterministic scripts) from **subjective judgment** (Antigravity agents).
Run four stages in order. Keep the two Stage 2 subagents blind to each other.

1. **Init and Account Dossier.** Scaffold the run with `scripts/init-run.ts`. Query read-only admin endpoints from [products](references/products.md). Have an Antigravity agent infer the user's persona, mental model, and "worth paying for" bar into `dossier.md` plus `inventory.json`. Never mutate customer data in Stage 1.
2. **Parallel Blind Antigravity Subagents.** Launch both via `invoke_subagent` (or fan out a 3 to 5 user batch with `run_workflow`, see [Antigravity orchestration](references/antigravity-workflow.md)):
   - **Subagent A (Impersonated Walkthrough & Visual Critique):** Give it ONLY `dossier.md`, `run-manifest.json`, and [roleplay instructions](references/roleplay-prompt.md). It impersonates the user, captures and visually inspects screenshots, judges trust/clarity/framing in character, and spots UX gaps and product opportunities.
   - **Subagent B (Independent Crawl & Deep Subjective Audit):** Give it ONLY the live domain(s) and [crawl instructions](references/crawl-prompt.md). Never pass product findings. It runs `scripts/crawl-site.ts` as a mechanical first pass, then performs subjective SEO, content, and template-value analysis (using the `browser` subagent when pages are JS-rendered).
3. **Reconcile and Vision Filter.** Cross-join `inventory.json`, `roleplay/REPORT.md`, and `crawl/REPORT.md` using [reconciliation and outreach](references/reconcile-and-outreach.md). Filter every gap through the target product's `VISION.md`. Route cross-product gaps to the sibling repository.
4. **Ship, Refresh, and Draft Outreach.** Fix confirmed product defects fleet-wide with failing regression tests first. Re-verify the impersonated dashboard after deploy. Apply only safe, logged, reversible account refreshes. Draft the customer email and wait for Harlan's explicit approval before sending.

## Quick start

Scaffold a new run directory under `~/scratch/overserve/` and a scorecard note under `~/notes/`:

```bash
node --experimental-strip-types harlan-agent-kit/skills/overserve/scripts/init-run.ts \
  --product nuxtseo \
  --domain example.com \
  --user handle \
  --user-id <userId> \
  --site-id <siteId>
```

Run the independent live-site crawl directly (or inside Subagent B):

```bash
node --experimental-strip-types harlan-agent-kit/skills/overserve/scripts/crawl-site.ts \
  --url https://example.com \
  --out ~/scratch/overserve/<run>/crawl \
  --max-pages 40
```

## Hard rules

- **Stay read-only during inspection.** Never change settings, dismiss actions, alter excludes, or trigger mutations inside an impersonated browser session.
- **Keep subagents blind.** Subagent A never sees crawl results or internal bug lists. Subagent B never sees product data. Independent evidence exposes real gaps.
- **Respect browser identity.** Admin impersonation on all three products requires `harlan@harlanzw.com` in Harlan's `Default` Chrome profile. Check the signed-in email before opening admin routes. Exit impersonation when done.
- **Respect `VISION.md` boundaries.** Do not recommend crawl scores for `gscdump.com` or generic SEO suites for `requestindexing.com`. File each gap against the product that owns it.
- **Never publish or email silently.** Always show exact email text to Harlan and wait for approval. Never mutate user-owned excludes, brand terms, alerts, or billing without owner consent.
- **Fix the category, not one row.** When an audit uncovers a product bug, ship a pull request with a failing regression test before auditing the next user.

## References

- [Antigravity agent orchestration (single-user and cohort fan-out)](references/antigravity-workflow.md)
- [Product adapters, routes, and VISION boundaries](references/products.md)
- [Subagent A: impersonated walkthrough instructions](references/roleplay-prompt.md)
- [Subagent B: independent live-site crawl instructions](references/crawl-prompt.md)
- [Reconciliation rubric, change log, and outreach templates](references/reconcile-and-outreach.md)
