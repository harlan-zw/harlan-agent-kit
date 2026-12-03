# Reconciliation, Guardrails, and Outreach

Use this Reference in Stage 3 and Stage 4 after both subagents finish.

## Stage 3: Cross-Join Reconciliation

Read all three sources side by side:
1. `<runDir>/inventory.json` and `<runDir>/dossier.md` (what the product stored and who the user is).
2. `<runDir>/roleplay/REPORT.md` (what the user actually sees and trusts).
3. `<runDir>/crawl/REPORT.md` (what is actually true on the live site).

Verify every major claim against production code or live HTTP before classifying it. Subagents move fast and can misread a feature or miss a recent deploy.

### Gap classification matrix

Tag every finding with **one primary category** and **one owning repo**:

| Category | Meaning | Action |
| --- | --- | --- |
| `P1 Product Defect` | Wrong/misleading data, false-positive rule, count mismatch, broken link, sync/MCP error, silent dismissal | Ship fleet-wide PR with failing regression test before next customer |
| `P1/P2 Product Gap` | Live site issue or user goal inside `VISION.md` that the product missed or failed to diagnose | File Brief or ship PR in owning repo |
| `P2 UX / Trust` | Stale timestamps, jargon leak, unlabeled tile, missing beginner framing or prompt handoff | Ship PR in owning repo |
| `Customer Site Win` | Real issue on the customer's site (surfaced by product or crawl) | Include top 3 in human-approved outreach email |
| `Safe Account Refresh` | Recrawl, crawl-budget reset, stuck sync retry | Execute after fixes deploy; log before/after |
| `Consent-Required Config` | `excludedPaths`, confirmed `brandKeywords`, alerts, GSC property links, billing | **Never mutate silently.** Propose in outreach email |
| `Sibling / Out of Vision` | Valid gap that belongs to another product (`gscdump` vs `requestindexing` vs `nuxtseo`) or violates `VISION.md` | Route to sibling repo or park explicitly |

### Cross-product routing filter

- Sync, archival, MCP tools, CLI, sitemap parsing, URL inspection, or IndexNow submission engine -> `~/sites/gscdump.com`
- Non-technical single-purpose indexing UI, First Site report, IndexNow hosting setup, allowance copy -> `~/sites/requestindexing.com`
- Crawling, technical SEO rules, CrUX/Lighthouse, DataForSEO markets/keywords/competitors/backlinks, ranked Next Actions -> `~/sites/nuxtseo.com`

---

## Stage 4: Fleet-Wide Fixes, Safe Refreshes, and Outreach

### 1. Fix fleet-wide first

- Never patch one customer's database row when the underlying rule, query, parser, or UI component is broken for all users.
- Add a failing behavior test first, open a pull request, and wait for deploy.
- After deploy, trigger a safe refresh (if needed) and do a quick impersonated post-fix check to confirm the customer's screen is clean.

### 2. Mandatory reversible change log

Log every account action in the customer's scorecard note (`~/notes/<product>-<slug>-overserve-<YYYY-MM-DD>.md`) **before** executing it:

```markdown
## Account Changes Applied (Reversible Log)
| Timestamp (UTC) | Field / Action | Before | After | Reversible via |
| --- | --- | --- | --- | --- |
| 2026-12-03 01:10 | Admin recrawl | Crawl #10 (stale rules) | Crawl #11 triggered | Automatic next crawl |
```

### 3. Human-approved customer outreach

Hard rule: **Always draft the email, show the exact text to Harlan, and wait for explicit approval.** Never send email under Harlan's name on your own.

Keep emails warm, direct, concise, and free of jargon or walls of text.

#### Template A: `nuxtseo.com`

```text
Subject: Quick check on <domain> in Nuxt SEO Pro

Hey <First Name or Handle>,

I took a quick look at <domain> in Nuxt SEO Pro today to make sure your data and crawl setup look right.

What I checked:
- Your latest crawl coverage, sitemap, and live page headers on <domain>.
- Your Markets, brand terms, and connected Sources (GSC / Bing).

What I refreshed in your account:
- <Exact reversible action, or "No settings were changed; I only refreshed your crawl data.">

Top 3 SEO wins waiting in your Next Actions:
1. <Win 1: concrete issue + URL or route family + why it matters>
2. <Win 2: concrete issue + URL or route family + why it matters>
3. <Win 3: concrete issue + URL or route family + why it matters>

You can view them directly here:
https://nuxtseo.com/pro/dashboard/sites/<publicId>/next-actions

<Optional consent ask: e.g., I noticed your Primary market is still US. Want me to switch it to <Country>?>

Reply if you want me to undo any of these or dig deeper into any of the three items above.

Cheers,
Harlan
```

#### Template B: `gscdump.com`

```text
Subject: Quick check on <domain> in gscdump

Hey <First Name or Handle>,

I checked your gscdump setup for <domain> today to make sure your Search Console archive and agent connection are running cleanly.

What I checked:
- Your sync coverage, recent jobs, and live sitemap/indexing signals on <domain>.
- Your connected properties and MCP / CLI setup.

What I fixed or refreshed:
- <Exact fix or reversible sync refresh, or "Everything was already syncing cleanly.">

Top things I spotted on <domain>:
1. <Concrete Search Console or indexing finding + affected URLs>
2. <Concrete opportunity or starter prompt tailored to their About-you goal>

<Optional starter prompt they can paste straight into Claude/ChatGPT/Codex.>

Reply if anything looks off or you want help wiring up the rest of your sites.

Cheers,
Harlan
```

#### Template C: `requestindexing.com`

```text
Subject: Quick check on indexing for <domain>

Hey <First Name or Handle>,

I took a quick look at <domain> in Request Indexing today to see why pages are or are not getting indexed.

What I checked:
- Your sitemap, robots rules, canonical tags, and live page headers on <domain>.
- Your Google Search Console and IndexNow connection status.

Top indexing fixes I found on <domain>:
1. <Win 1: concrete indexing blocker + URL or template + plain-English fix>
2. <Win 2: concrete indexing blocker + URL or template + plain-English fix>
3. <Win 3: concrete indexing blocker + URL or template + plain-English fix>

You can check your live indexing status here:
https://requestindexing.com/pro/dashboard/sites/<siteId>/indexing

Reply if you want me to take a closer look at any of those URLs.

Cheers,
Harlan
```

### 4. Tracker update

Record every audited customer in `~/notes/overserve-tracker.md`:

```markdown
| Product | Domain | User / Public ID | Plan | Audit Date | PRs Shipped | Email Approved | Status | Note |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
```
