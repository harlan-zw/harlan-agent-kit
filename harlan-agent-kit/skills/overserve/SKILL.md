---
name: overserve
description: Run active-user over-serve sweeps, impersonated walkthroughs, and value audits across products using each site's docs/runbooks/overserve.md contract. Use for customer value audits, retention checks, and over-serve sweeps.
license: MIT
---

# Over-serve

Audit active customer accounts against each site's value bar, verify gaps in code, and prepare evidence-backed reports and outreach drafts.
Each site repository owns its admin endpoints, impersonation flow, active-user rules, and rubric in `<repo>/docs/runbooks/overserve.md`.

## Site contract discovery

1. Locate target repositories from `~/sites/SITES.md` or the user's request.
2. Read each site's `<repo>/docs/runbooks/overserve.md`, `VISION.md`, `GLOSSARY.md`, and `COPY.md` before querying data.
3. If a target site lacks `<repo>/docs/runbooks/overserve.md`, stop that site's sweep and report which site needs the runbook. Never borrow another site's queries or admin endpoints.

## Sweep ledger and batching

Use each site runbook's declared tracker (`~/notes/overserve-tracker-<product>.md`, or `~/notes/overserve-tracker.md` when declared as default). Keep customer PII in `~/notes/` and `~/scratch/overserve/`, never in Git.

- Read the site tracker first for the active Sweep #.
- Standard batch: 10 active unchecked users in 2 waves of 5 (fewer if fewer remain), rotating evenly across target sites, with at most 3 to 5 concurrent isolated workers. Use 3 users only for quick spot-checks.
- Sample a stratified mix: power or paying, recent mid-tier or trial, and stalled or high-friction users.
- Skip `Checked`, `In progress`, `Skipped (inactive)`, and other sessions' `Queued (Batch N)` rows unless Harlan names them.
- For parallel sessions, pre-lock disjoint `Queued (Batch N)` rows before starting. Mutate only your own batch rows and append dated `### Batch N` signal subsections without rewriting earlier batch totals.
- Mark picked users `In progress` before launching subagents, then `Checked` after writing their report.
- When 0 unchecked active users remain for a site or sweep, summarize the sweep, increment Sweep #, and start fresh.
- In replies, pair `https://notes.localhost/notes/<slug>` links with `file://` paths for reports and trackers.

## Hard safety fences

- **Read-only:** Never save, delete, dismiss, disconnect, reset, or mutate customer settings, brand terms, exclusions, alerts, or billing.
- **Secrets:** Never print or save keys or secrets. Never `source` `.env` directly; extract only the needed key line.
- **Evidence:** Prove every claim with a screenshot, URL, header, SQL or API row, or `file:line`. Label guesses explicitly.
- **Browser and impersonation:** Read [browser](../browser/SKILL.md) first. When the runbook provides headless read-only `POST /api/admin/users/<id>/view`, mint a 10-minute read-only cookie per user in an isolated `agent-browser --session <product>-<batch>-<slug>` session for parallel walkthroughs. Confirm the active session matches the target user and `readOnly: true` before walking; omit admin auth headers (`x-api-key`, `x-admin-api-key`, `authorization`) when an `adminView` cookie is active; close each session (`agent-browser --session <name> close`) when done. Only when a site lacks headless `/view`, fall back to Harlan's `Default` Chrome profile (`--auto-connect --pin-tab`), reuse task-owned named tabs sequentially per origin, close task tabs, and exit impersonation cleanly between users. Never run `agent-browser close --all`.
- **Files, PNGs, and permissions:** Store raw evidence in `~/scratch/overserve/<product>-<slug>-<YYYY-MM-DD>/`. Copy PNGs to `~/notes/overserve-<product>-<slug>-<YYYY-MM-DD>-assets/`, visually inspect every captured PNG via `read_file` (or `view_image` if unavailable), and embed the top 4 to 6 via relative links. Apply `chmod 644` to every written `.md` (reports, synthesis notes, trackers) and PNG, and `chmod 755` to every `~/notes/overserve-*-assets/` directory so `notes.localhost` serves them.
- **Private safety hold:** If public site metadata raises trust, safety, or legal concerns, stop media inspection and outreach immediately and flag the account for Harlan's private review.
- **Outreach approval:** Show exact text and get explicit approval before sending email or publishing under Harlan's name.
- **Zero PII in Git:** Commit zero customer domains, emails, user IDs, or private data in code, tests, fixtures, or pull requests. Use synthetic fixtures only (`studio-example.com`, `owner@agency-example.com`).

## Live verification and false-positive gates

- Run live HTTP probes with `curl`, not default Python `urllib` (Cloudflare WAF blocks `urllib` with `403`).
- Before flagging a cross-host `robots.txt`, sitemap, or 0-click root as a bug, open `https://<host>/` live for an intentional rebrand splash page or 301 redirect-only root.
- When DNS resolves, confirm any single-host timeout from a second region before diagnosing an origin outage.
- Before blaming Cloudflare for `HTTP 526` or SSL errors, check live DNS, NS records, origin headers, and `openssl` certificates (Workers egress synthesizes `526` for non-Cloudflare origins).
- Before claiming a config flag such as `send_page_view: false` silently drops tracking, inspect rendered client JS bundles.
- Before linking an older defect such as certificate expiry to a later traffic drop, verify matching dates; avoid asserting causation without timeline proof.
- Compare error and job timestamps against merged and deployed pull requests by checking the actual deploy workflow run, rather than `git HEAD` or merge time alone.
- Before filing ownership, empty-tab, or missing-CTA defects from read-only admin view, check both `admin-view-policy` and `isAdminView` capability or copy branches (`ownsSite=false`, `managesSite=false`, suppressed reconnect CTAs, cached-only third-party reads). Separately flag real UI leaks where destructive controls (delete account, disconnect integration) stay enabled in read-only mode.
- Live-recheck every user-facing fix, countdown, and site state immediately before presenting outreach drafts and before opening Stage 4 pull requests.

## Outreach privacy, skips, and boundaries

- Batch-skip outreach when the user is unsubscribed (`emailUnsubscribes`), received an automated drip or notification within 7 days (`notificationLog30d` or equivalent), is partner-delegated with no direct relationship, already has prior founder outreach in the tracker, or has no product-native anchor event.
- Exclude private details from unsolicited outreach: unconnected OAuth or Search Console properties (`available-sites`), exact private telemetry (MCP query counts, click or impression totals), private tracking IDs (GA4 measurement IDs), DNS TXT records, reverse-proxy details, VPS internals, and third-party dashboard toggles.
- Avoid `"while checking new accounts"` or account-snooping openers. Anchor outreach on a product-native reason: a fix for their error, a silenced alert, or a reply to their report.
- Keep cold founder emails under 150 words on 1 to 2 urgent or high-value product-native catches. If live checks fail a lead's premises, mark it `SKIP` and drop outreach.

## Universal 3-horizon value test

Pass these three horizons plus `<repo>/docs/runbooks/overserve.md`'s rubric to Stages 2A and 2C:

1. **First 10 minutes (Day-1 aha):** Confirm a new user gets a concrete, trustworthy, site-specific answer without empty screens, readiness errors, or silent waits.
2. **Agent-native first (1-paste handoff):** Inspect on-screen prompts, CLI commands, and MCP copy. Confirm a fresh coding agent succeeds in one paste with zero token or config homework.
3. **Month-2+ recurring value:** Verify outbound emails, alerts, digests, or automated receipts sent in the last 30 days. Flag silent gaps or missing ongoing pull as P1 retention gaps.

## Workflow

Run Step 0 through Stage 3 for every sweep. Run Stage 4 only after Harlan approves quick-win fixes.

### Step 0: Browser and admin auth

- With headless `POST /api/admin/users/<id>/view`, verify admin API auth per the runbook without connecting to Chrome.
- For any site lacking headless `/view`, test `agent-browser --session harlan-overserve-walk --auto-connect --pin-tab tab list` and `/admin` sign-in on those origins. Ask Harlan in one upfront prompt before Stage 2A if remote debugging or sign-in is missing.

### Stage 1: Read-only inventory and persona dossier (parallel per user)

1. Collect read-only inventory, telemetry, job logs, and 30-day outbound deliveries per the site runbook.
2. Infer business model, skill level, locale, site count, workflow, observed friction, and value bar.
3. Write `<runDir>/dossier.md` with customer facts and inferred persona only (no internal code bugs).

### Stage 2A: Impersonated walkthrough (blind subagent)

1. Pass only `<runDir>/dossier.md`, the 3-horizon test, the site rubric, and the impersonation entry point.
2. Run parallel isolated `agent-browser` sessions (3 to 5 concurrent max) via headless `/view`, or sequentially per origin in Chrome when headless `/view` is absent.
3. Walk in character and inspect every captured PNG via `read_file` (or `view_image`).
4. Check cross-tab math consistency, run a DOM check on external Site and Page links (`a[target="_blank"]`) for relative `href`s resolving to the app host, and reload multi-step setup screens to confirm keys and state persist.
5. Tag read-only `403`, `Access denied`, or unavailable states as "verify outside impersonation", and note any destructive controls left enabled in read-only mode.
6. Write `<runDir>/roleplay/REPORT.md` (value verdict, trust risks, UI or data defects, blunt questions, wins).

### Stage 2B: Outside full-site audit (optional, parallel blind subagent)

1. Run Stage 2B only when `<repo>/docs/runbooks/overserve.md` enables it.
2. Pass only the live domains and zero product data.
3. Crawl live pages, detect real hosting, framework, and analytics stack, and audit live SERPs and competitors.
4. Write `<runDir>/crawl/REPORT.md` (top site issues, detected stack, opportunities, verified wins).

### Stage 2C: Free-range value hunter (parallel unrestricted subagent per user)

1. Cross-join Stages 1, 2A, 2B (if run), telemetry and job logs, live web checks, and local site code.
2. Quantify exact value left on the table against what the product surfaced.
3. Compare configured account features against the detected live stack: separate supported-but-unconnected setup offers from unsupported integration demand signals.
4. Record unexpected discoveries and high-leverage product bets.

### Stage 3: Verify, route, report, and mark off (coordinator)

1. Verify major claims against production code, live `curl` HTTP checks, deployed workflow timestamps, and the verification gates above.
2. Route findings strictly by `VISION.md`: owning site repo, shared upstream package, integration demand log, customer setup and outreach wins, safe account refresh (logged before and after, post-deploy only), consent-required config (ask in email, never mutate silently), or out of vision (parked with a one-line reason).
3. Write one standalone report per user at `~/notes/overserve-<product>-<slug>-<YYYY-MM-DD>.md`: Mermaid summary, persona, value verdict, embedded proof PNGs, gap and setup analysis, routed issues, reversible change log (`Timestamp (UTC) | Field / Action | Before | After | Reversible via`), and a short, warm, plain-English draft outreach email for Harlan's approval or `SKIP`.
4. Update only this batch's rows to `Checked`, append dated `### Batch N` signals in the site tracker, and apply `chmod 644` (`.md`, `.png`) and `chmod 755` (`*-assets/`).
5. Return `https://notes.localhost/notes/<slug>` links with `file://` paths for reports and the tracker, plus a ranked table (`Next step | Impact /100 | Effort S/M/L | Confidence /100 | Owner | Why`).

### Stage 4: Quick-win fix pull requests (optional, on approval)

If another Codex batch owns the fix, [follow its pull request](../pr-triage/references/chat-queue.md#record-a-handoff).
Reuse the owner’s delivery evidence. Never open a duplicate fix or ask for the same decision twice.

1. Live-recheck user-facing fixes, countdowns, and site state before opening pull requests.
2. After Harlan approves quick-win fixes, launch parallel `wt` worktree subagents: one per owning repo, splitting multi-fix waves in one repo by disjoint file ownership so worktrees do not conflict.
3. Add failing synthetic non-PII regression tests first, including non-ASCII and Unicode fixtures (Persian, Arabic, CJK, Cyrillic, accented Latin) for URL, brand, or text parsing fixes. Enforce `GLOSSARY.md`, `COPY.md`, and passing lint, typecheck, and tests. For Nuxt commands in non-interactive shells, run `NUXT_TELEMETRY_DISABLED=1 ... < /dev/null`.
4. Verify upstream package contracts before shipping host workarounds; if a temporary pnpm patch is needed, document the upstream fix and removal trigger.
5. Open each pull request with [pr](../pr/SKILL.md) without `harlan-agent-auto-merge`, and log pull request links in the site tracker. When Pulld is offline or unavailable, run an independent read-only adversarial review before merge or handoff.
6. Verify the production deploy workflow run completed on the merged SHA before closing Stage 4 or claiming a fix is live.
