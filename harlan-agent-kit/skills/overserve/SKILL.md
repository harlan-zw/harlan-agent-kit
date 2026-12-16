---
name: overserve
description: Run active-user over-serve sweeps, impersonated walkthroughs, and value audits across products using each site's docs/runbooks/overserve.md contract. Use for customer value audits, retention checks, and over-serve sweeps.
license: MIT
---

# Over-serve

Audit active customer accounts against each site's value bar, verify gaps in code, and prepare evidence-backed reports and outreach drafts.
Each site repository owns its admin endpoints, impersonation flow, active-user rules, and rubric in `<repo>/docs/runbooks/overserve.md`.

## Site contract discovery

1. Locate target repositories from `~/SITES.md`, `~/sites/SITES.md`, or the user's request.
2. Read each site's `<repo>/docs/runbooks/overserve.md`, `VISION.md`, `GLOSSARY.md`, and `COPY.md` before querying data.
3. If a target site lacks `docs/runbooks/overserve.md`, stop and report the missing runbook.

## Defaults and sweep ledger

Track sweeps in `~/notes/overserve-tracker.md`. Keep all customer PII in `~/notes/` and `~/scratch/overserve/`, never in Git.

- Read `~/notes/overserve-tracker.md` first to get the active Sweep #.
- Default to 3 active unchecked users (or fewer if fewer remain), rotating evenly across target sites.
- Sample a stratified mix: 1 power or paying user, 1 recent mid-tier or trial user, and 1 stalled or high-friction user.
- Unless Harlan names them, skip users marked `Checked`, `In progress`, or `Skipped (inactive)` in the current sweep.
- Mark picked users `In progress` before launching subagents, then `Checked` after writing their report.
- When 0 unchecked active users remain for a site or sweep, summarize the sweep, increment Sweep #, and start fresh.

## Hard safety fences

- **Read-only:** Never save, delete, dismiss, disconnect, reset, or mutate customer settings, brand terms, exclusions, alerts, or billing.
- **Secrets:** Never print or save keys or secrets. Never `source` `.env` directly; extract only the needed key line.
- **Evidence:** Prove every claim with a screenshot, URL, header, SQL or API row, or `file:line`. Label guesses explicitly.
- **Browser:** Read [browser](../browser/SKILL.md) first. Use Harlan's `Default` Chrome profile and reuse task-owned named tabs. Close task tabs, exit impersonation cleanly, and never run `agent-browser close --all`.
- **Screenshots:** Store raw evidence in `~/scratch/overserve/<product>-<slug>-<YYYY-MM-DD>/`. Copy PNGs to `~/notes/overserve-<product>-<slug>-<YYYY-MM-DD>-assets/` with `chmod 644`, inspect every PNG via `read_file`, and embed the top 4 to 6 via relative links.
- **Outreach:** Never send email or publish under Harlan's name without showing exact text and receiving explicit approval.
- **Zero PII in Git:** Never commit customer domains, emails, user IDs, or private data in code, tests, fixtures, or pull requests. Use synthetic fixtures only (`studio-example.de`, `owner@agency-example.com`).

## Live verification before flagging customer bugs

- Before flagging a cross-host `robots.txt`, sitemap, or 0-click root as a bug, open `https://<host>/` live. Check for an intentional rebrand splash page or a 301 redirect-only root.
- Before blaming Cloudflare for `HTTP 526` or SSL errors, check live DNS, NS records, origin headers, and `openssl` certificates. Cloudflare Workers egress synthesizes `526` for non-Cloudflare origins.
- Before claiming a config flag such as `send_page_view: false` silently drops tracking, inspect rendered client JS bundles.
- Before linking an older defect such as an old certificate expiry to a later traffic drop, verify the timeline. Never assert causation without matching dates.
- Immediately before drafting outreach, re-verify every user-facing fix and date countdown against live state.

## Outreach privacy and overstep boundaries

- Never name unconnected OAuth or Search Console properties (`available-sites`) that the user chose not to connect.
- Never quote exact private usage telemetry, such as MCP query counts or click and impression totals, in unsolicited outreach.
- Never cite private tracking IDs (such as GA4 measurement IDs) or DNS TXT verification records. Omit reverse-proxy details, VPS internals, and third-party dashboard toggles.
- Never open with `"while checking new accounts"` or account-snooping phrasing. Anchor outreach on a product-native reason: a fix for their error, a silenced alert, or a reply to their report.
- Before proposing immediate manual outreach, check recent automated or drip emails (`notificationLog30d` or equivalent). Avoid back-to-back emails to the same user.
- Keep cold founder emails under 150 words, focused on 1 to 2 urgent or high-value product-native catches. If a lead's premises fail live checks, mark it `SKIP` and drop outreach.

## Universal 3-horizon value test

Pass these three horizons plus the site rubric from `<repo>/docs/runbooks/overserve.md` to Stages 2A and 2C:

1. **First 10 minutes (Day-1 aha):** Check if a new user gets a concrete, trustworthy, site-specific answer without empty screens, readiness errors, or silent waits.
2. **Agent-native first (1-paste handoff):** Inspect the actual on-screen prompt, CLI command, or MCP copy. Check if a fresh coding agent succeeds in one paste with zero token or config homework.
3. **Month-2+ recurring value:** Verify outbound emails, alerts, digests, or automated receipts sent in the last 30 days. Flag silent gaps or missing ongoing pull as P1 retention gaps.

## Workflow

Run Step 0 through Stage 3 for every sweep. Run Stage 4 only after Harlan approves quick-win fixes.

### Step 0: Browser and admin auth

Test `agent-browser --session harlan-overserve-walk --auto-connect --pin-tab tab list` and verify `/admin` sign-in on all target origins. If remote debugging or any origin sign-in is missing, ask Harlan in one upfront prompt before Stage 2A.

### Stage 1: Read-only inventory and persona dossier (parallel per user)

1. Collect read-only inventory, telemetry, job logs, and 30-day outbound deliveries per the site runbook.
2. Infer business model, skill level, locale, site count, workflow, observed friction, and value bar.
3. Write `<runDir>/dossier.md` with customer facts and inferred persona only (no internal code bugs).

### Stage 2A: Impersonated walkthrough (blind subagent, sequential per origin)

1. Pass only `<runDir>/dossier.md`, the 3-horizon test, the site rubric, and the impersonation entry point.
2. Run one user at a time per product origin so shared session cookies do not collide.
3. Walk the app in character and visually inspect every captured PNG with `read_file`.
4. Check cross-tab math consistency across adjacent tabs.
5. Reload multi-step setup screens to confirm keys and state persist without resetting.
6. Tag any `403`, `Access denied`, or unavailable status in read-only admin view as "verify outside impersonation".
7. Write `<runDir>/roleplay/REPORT.md` (value verdict, trust risks, UI or data defects, blunt questions, wins).

### Stage 2B: Outside full-site audit (optional, parallel blind subagent)

1. Only if `<repo>/docs/runbooks/overserve.md` enables an outside full-site audit, run Stage 2B.
2. Pass only the live domains and zero product data.
3. Crawl live pages, detect the real hosting, framework, and analytics stack, and audit live SERPs and competitors.
4. Write `<runDir>/crawl/REPORT.md` (top site issues, detected stack, opportunities, verified wins).

### Stage 2C: Free-range value hunter (parallel unrestricted subagent per user)

1. Cross-join Stages 1, 2A, 2B (if run), telemetry and job logs, live web checks, and local site code.
2. Quantify exact value left on the table against what the product surfaced.
3. Compare configured account features against the detected live stack: separate supported-but-unconnected setup offers from unsupported integration demand signals.
4. Record unexpected discoveries and high-leverage product bets.

### Stage 3: Verify, route, report, and mark off (coordinator)

1. Verify major claims against production code, live HTTP, and the live-verification rules above. Check `admin-view-policy` before filing read-only `403` or `Access denied` findings as customer bugs.
2. Route findings strictly by `VISION.md`: owning site repo, shared upstream package, integration demand log, customer setup and outreach wins, safe account refresh (logged before and after, post-deploy only), consent-required config (ask in email, never mutate silently), or out of vision (parked with a one-line reason).
3. Write one standalone report per user at `~/notes/overserve-<product>-<slug>-<YYYY-MM-DD>.md`: Mermaid summary, persona, value verdict, embedded proof PNGs, gap and setup analysis, routed issues, reversible change log (`Timestamp (UTC) | Field / Action | Before | After | Reversible via`), and either a short, warm, plain-English draft outreach email for Harlan's approval (following the outreach boundaries above) or `SKIP`.
4. Mark users `Checked` and log demand signals in `~/notes/overserve-tracker.md`.
5. Return report links, the tracker link, and a ranked table (`Next step | Impact /100 | Effort S/M/L | Confidence /100 | Owner | Why`).

### Stage 4: Quick-win fix pull requests (optional, on approval)

1. Only after Harlan approves quick-win fixes, launch one parallel `wt` worktree subagent per owning repository.
2. Require failing regression tests first, synthetic non-PII fixtures only, `GLOSSARY.md` and `COPY.md` compliance, and passing lint, typecheck, and tests.
3. Open each pull request with [pr](../pr/SKILL.md), never add `harlan-agent-auto-merge`, and log pull request links in `~/notes/overserve-tracker.md`.
