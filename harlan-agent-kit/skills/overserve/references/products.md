# Product Adapters

Use this Reference to query read-only account state, start and stop impersonation, walk the right routes, and enforce each product's `VISION.md` fence.

## Comparison matrix

| Product | Repo | Admin API auth | Impersonation | Session caveat | Primary `VISION.md` owner |
| --- | --- | --- | --- | --- | --- |
| `nuxtseo` | `~/sites/nuxtseo.com` | `x-admin-api-key: $NUXT_ADMIN_API_KEY` | `GET /api/admin/impersonate?userId=<id>` | 4h httpOnly cookie; stop clears cookie only | Crawl, audits, joined analysis, ranked Next Actions |
| `gscdump` | `~/sites/gscdump.com` | `x-api-key: $GSCDUMP_ADMIN_API_KEY` (self-minted admin key) or admin session | `POST /api/admin/users/<u_publicId>/view` | **10-min read-only TTL**; replaces admin cookie; exit needs Google re-login | GSC/Bing archive, sync, MCP, CLI, indexing evidence |
| `requestindexing` | `~/sites/requestindexing.com` | Admin session (`harlan@harlanzw.com`) on `/api/admin/*` | **Not built yet** (prerequisite gap) | Use admin views + live crawl + linked `gscdump` view until built | Single-purpose indexing status, submission, sitemaps |

---

## 1. `nuxtseo.com` (Nuxt SEO Pro)

### Selection criteria

Pick active accounts matching at least three signals:
- Owner signed in within the last 14 days.
- At least one connected source (GSC, Bing, or Web Analytics).
- At least one completed crawl in the last 30 days.
- Paying Pro subscriber or active trial nearing conversion.

### Read-only Admin API queries

Load `NUXT_ADMIN_API_KEY` from the environment. Never echo or save the key in notes or logs.

```bash
# Cohort discovery
curl -sS "https://nuxtseo.com/api/admin/resources/teams?limit=50" \
  -H "x-admin-api-key: $NUXT_ADMIN_API_KEY"
curl -sS "https://nuxtseo.com/api/admin/resources/users?limit=50" \
  -H "x-admin-api-key: $NUXT_ADMIN_API_KEY"
curl -sS "https://nuxtseo.com/api/admin/resources/sites?limit=50" \
  -H "x-admin-api-key: $NUXT_ADMIN_API_KEY"

# Single account and site inventory
curl -sS "https://nuxtseo.com/api/admin/sites/<siteId>" \
  -H "x-admin-api-key: $NUXT_ADMIN_API_KEY"
curl -sS "https://nuxtseo.com/api/admin/resources/audits?siteId=<siteId>&limit=10" \
  -H "x-admin-api-key: $NUXT_ADMIN_API_KEY"
curl -sS "https://nuxtseo.com/api/admin/resources/audit-findings?siteId=<siteId>&limit=100" \
  -H "x-admin-api-key: $NUXT_ADMIN_API_KEY"
curl -sS "https://nuxtseo.com/api/admin/users/<userId>/activation" \
  -H "x-admin-api-key: $NUXT_ADMIN_API_KEY"
```

### Impersonation

- **Start:** Open `https://nuxtseo.com/api/admin/impersonate?userId=<userId>` in Harlan's signed-in Chrome (`Default` profile).
- **Stop:** Open `https://nuxtseo.com/api/admin/impersonate` (or click **Stop** in the top banner). Harlan stays signed in.

### Route manifest (`<id>` = site `publicId`)

1. `/pro/dashboard` (Portfolio overview)
2. `/pro/dashboard/sites/<id>` (Site overview)
3. `/pro/dashboard/sites/<id>/next-actions` (open top 3 actions + Work Prompts)
4. `/pro/dashboard/sites/<id>/activity`
5. `/pro/dashboard/sites/<id>/search-console` (plus `/pages`, `/queries`, `/insights`, `/indexing`)
6. `/pro/dashboard/sites/<id>/webmaster-tools/indexing` and `/crawl`
7. `/pro/dashboard/sites/<id>/site-explorer` and Link Explorer
8. `/pro/dashboard/sites/<id>/keywords` (test **Open action** links)
9. `/pro/dashboard/sites/<id>/serp`
10. `/pro/dashboard/sites/<id>/competitors`
11. `/pro/dashboard/sites/<id>/backlinks` and `/mentions`
12. `/pro/dashboard/sites/<id>/web-analytics` and `/ai-traffic`
13. `/pro/dashboard/sites/<id>/indexnow`
14. `/pro/dashboard/alerts` and `/pro/dashboard/reports`
15. `/pro/dashboard/sites/<id>/settings` (Markets, Brand terms, Crawl excludes, Hosting)

### High-yield defect checklist

- Primary market still US (`2840`) on a non-US site.
- Generic industry phrases saved as `brandKeywords`.
- Stale `excludedPaths` freezing Page Issues or hiding earning templates.
- Missing sitemap locales in Site Explorer.
- Stale "Detected X ago" without "Last confirmed" dates, or Work Prompts missing the target query.
- Cross-locale link suggestions or cannibalizing Next Action targets.
- Count mismatches across Overview, Competitors, Pages crawled, HTTP errors, and Referring domains.
- Unlabeled Bing vs Google tiles, or hostless duplicate `/` paths in Bing Pages.
- Silently dismissed default alerts or missing scheduled summaries.

### Safe vs consent-required mutations

- **Safe proactive:** Ship code fix -> `POST /api/admin/sites/<publicId>/crawl-budget` (`{"scope":"all"}` when blocked) -> `POST /api/admin/sites/<publicId>/crawl`.
- **Requires owner consent:** Editing `excludedPaths`, overwriting confirmed `brandKeywords`, dismissing Actions, changing alerts/billing, deleting keywords/competitors.

### `VISION.md` fence

Owns joined analysis, crawling, technical SEO rules, CrUX/Lighthouse, DataForSEO market data, and ranked Next Actions. Raw GSC archival belongs in `gscdump.com`.

---

## 2. `gscdump.com`

### Selection criteria

Pick active or stalled users matching at least two signals:
- Filled in "About you" onboarding answers (`onboardingAnswers`).
- Connected at least one GSC or Bing site within the last 30 days.
- Active MCP/CLI calls, high web UI traffic, or Day-1 errors (`scope_missing`, `record_not_ready`, `tool_error`, `failed_jobs`).
- Multi-site agency/operator (3+ available properties) or solo builder trying to connect Claude/ChatGPT/Codex.

### Read-only Admin API queries

Use Harlan's self-minted admin API key (`x-api-key`, never a partner key) or Harlan's signed-in browser session on `https://gscdump.com/admin`.

```bash
# List recent users
curl -sS "https://gscdump.com/api/admin/users?limit=50" \
  -H "x-api-key: $GSCDUMP_ADMIN_API_KEY"

# User detail (includes onboarding answers, connected sites, failed jobs)
curl -sS "https://gscdump.com/api/admin/users/<numericUserId>" \
  -H "x-api-key: $GSCDUMP_ADMIN_API_KEY"

# Available vs connected GSC properties
curl -sS "https://gscdump.com/api/admin/users/<numericUserId>/available-sites" \
  -H "x-api-key: $GSCDUMP_ADMIN_API_KEY"
```

### Impersonation (Read-Only Admin View)

- **Start:** In Harlan's signed-in Chrome (`Default` profile), open `https://gscdump.com/admin/users`, open the target user, and click **View as user** (calls `POST /api/admin/users/<u_publicId>/view` and navigates to `/app`).
- **Enforced guardrails:** `server/middleware/01-admin-view.ts` blocks every non-allowlisted route and every mutation.
- **TTL caveat:** The view expires after **10 minutes**. Walk the core routes in one focused pass.
- **Stop:** Click **Exit user view** in the top banner (`DELETE /api/_auth/session`). Note that this clears Harlan's admin cookie; sign back in via `/auth/google` when starting the next user.

### Route manifest (`<siteUrl>` = encoded site slug/ID)

1. `/app` (Home / Overview)
2. `/app/sites` (Sites list and sync status)
3. `/app/search-console` and `/app/search-console-overview` (Portfolio view)
4. `/app/indexing` (plus `/changes`, `/issues`)
5. `/app/sites/<siteUrl>/search-console` (plus `/queries`, `/pages`, `/countries`, `/devices`, `/insights`)
6. `/app/sites/<siteUrl>/indexing` (plus `/urls`, `/sitemaps`, `/recovery`, `/canonical-mismatches`)
7. `/app/sites/<siteUrl>/webmaster-tools` (plus `/queries`, `/pages`, `/indexing`, `/crawl`)
8. `/app/sites/<siteUrl>/indexnow`
9. `/app/integrations` and `/app/developers`
10. `/app/settings/usage`, `/app/settings/activity`, `/app/settings/api-tokens`

### High-yield defect checklist

- `sync_status=synced` with zero `site_row_months` or zero `iceberg_days`.
- Day-1 `scope_missing`, `record_not_ready`, or `inspect-url` `tool_error` bursts.
- `failed_jobs` / DLQ storms (`snapshot-maintenance-pending`, `indexing/bing-evidence` OOM, `DrizzleQueryError`).
- Beginner or non-pro user ("New to it" / "Know the basics") landing on raw technical charts without plain-English framing or copyable ChatGPT/Claude prompts.
- Multi-site owner (3 to 26 properties) stuck with a flat 2-column table and no trend, comparison, or bulk-connect flow.
- `intents: ['build']` user never shown API key + SDK starter snippet on Verify.
- Missing homepage `/` in GSC Pages or unforgiving `siteId` resolution in MCP.

### Safe vs consent-required mutations

- **Safe proactive:** Ship code fix -> `POST /api/admin/trigger-sync`, `trigger-sitemap-sync`, or `trigger-indexing` for stuck partitions.
- **Requires owner consent:** Connecting/disconnecting GSC properties, rotating API keys, changing team membership, or altering billing/plan limits.

### `VISION.md` fence

Owns Google Search Console archival, sync coverage, multi-engine indexing evidence, MCP server, CLI, SDK, and public v1 protocol.
**Never add:** Site crawl scores, Lighthouse audits, DataForSEO rankings, hosted chat, or generic SEO fix actions (those belong in `nuxtseo.com`).

---

## 3. `requestindexing.com`

### Selection criteria

Pick active users matching at least two signals:
- Connected Google Search Console within the last 30 days.
- Submitted URLs via IndexNow or Google Indexing API, or ran URL inspections.
- Active on `/pro/dashboard/sites/<id>/indexing/*` or hit onboarding/IndexNow verification friction.
- Non-technical single-site owner arriving from Search or ChatGPT with unindexed pages.

### Read-only Admin endpoints (session-only today)

In Harlan's signed-in Chrome (`Default` profile, `harlan@harlanzw.com`):
- `GET https://requestindexing.com/api/admin/users`
- `GET https://requestindexing.com/api/admin/sites`
- `GET https://requestindexing.com/api/admin/jobs`
- `GET https://requestindexing.com/api/admin/funnel`
- `GET https://requestindexing.com/api/admin/daily-health`
- `GET https://requestindexing.com/api/admin/analytics/customer-insights`
- `GET https://requestindexing.com/api/admin/users/<id>/integration-activity`

### Impersonation status (Prerequisite Gap)

`requestindexing.com` does **not** have an impersonation or read-only `admin-view` endpoint yet (`apps/admin` only checks `harlan@harlanzw.com` session).

- **Until built:**
  1. Pull account inventory via the admin endpoints above in Harlan's browser session.
  2. If the user's underlying site lives on `gscdump.com`, inspect their GSC/indexing evidence via `gscdump.com` read-only `adminView`.
  3. Run Subagent B's full live-site crawl (focus heavily on sitemaps, IndexNow key file, canonicals, robots/X-Robots conflicts, soft 404s, and unindexed URL reasons).
  4. Record "Impersonation skipped: `requestindexing.com` lacks read-only `admin-view`" in the scorecard.
- **Prerequisite PR to ship in `~/sites/requestindexing.com`:** Port `gscdump.com`'s read-only `admin-view` pattern (`POST /api/admin/users/[id]/view`, 10-min TTL, allowlisted read-only middleware, visible exit banner) plus optional admin API key auth for read-only inventory.

### Route manifest (`<id>` = site ID)

1. `/pro/dashboard` (Overview)
2. `/pro/dashboard/sites` (Sites list)
3. `/pro/dashboard/indexing` (plus `/changes`, `/issues`)
4. `/pro/dashboard/sites/<id>` (Site home / First Site report)
5. `/pro/dashboard/sites/<id>/indexing` (plus `/urls`, `/sitemaps`, `/recovery`, `/watched`, `/submit`, `/submissions`, `/indexnow`, `/bing`)
6. `/pro/dashboard/sites/<id>/search-console` (plus `/queries`, `/pages`, `/countries`, `/bing`)
7. `/pro/dashboard/sites/<id>/webmaster-tools` and `/crawl`
8. `/pro/dashboard/integrations`, `/pro/dashboard/developers`, `/pro/dashboard/sites/<id>/settings`

### High-yield defect checklist

- First Site report shows empty, stale, or unexplained verdicts after Google connect.
- IndexNow key verification fails without actionable hosting-specific guidance.
- Sitemap drift or unindexed URLs lack plain-English "why not indexed + what to do next" guidance.
- Free allowance or quota refusals leak raw `gscdump` error strings instead of Request Indexing's own words.
- Agent setup onboarding fails to hand off cleanly to `gscdump` MCP.
- Non-technical copy leaks developer jargon (raw API terms, protocol internals, query builders).

### `VISION.md` fence

Single-purpose consumer app answering: "Is my page indexed, why not, and what do I do next?"
Runs strictly on the public `gscdump` v1 protocol.
**Routing rule:** If a gap is in sync, retention, inspection, sitemap parsing, or submission mechanics, file the fix in `~/sites/gscdump.com`, not `requestindexing.com`.
**Never add:** Crawler observability, LLM citation tracking, `llms.txt` injection, full Ahrefs-style suites, or its own MCP/CLI server.
