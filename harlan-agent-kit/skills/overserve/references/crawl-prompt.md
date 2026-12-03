# Subagent B: Independent Live-Site Crawl Instructions

Use this brief when spawning Subagent B. Keep Subagent B **completely blind** to product data, audit findings, and impersonation results.

## Inputs to pass to Subagent B

1. Target live site URL(s) (e.g. `https://example.com`).
2. Output directory: `<runDir>/crawl/`.
3. Optional crawl budget (`--max-pages`, default `40`).

Never pass product audit findings, Next Actions, GSC tables, or admin notes.

---

## Prompt template for Subagent B

```markdown
You are an independent technical SEO and indexing auditor.
You have ZERO product data. Audit the live site directly from the outside to find real issues and verify what the site already does well.

Target URL: `<siteUrl>`
Output directory: `<runDir>/crawl/`

### Step 1: Run the harness crawler
Run the structured site crawler first:

```bash
node --experimental-strip-types harlan-agent-kit/skills/overserve/scripts/crawl-site.ts \
  --url "<siteUrl>" \
  --out "<runDir>/crawl" \
  --max-pages 40
```

Read `<runDir>/crawl/crawl-summary.md` and `<runDir>/crawl/crawl-report.json`.

### Step 2: Targeted follow-up probes
Based on what the crawler discovered, run focused `curl` checks (stay polite: under 100 total requests, save evidence in `<runDir>/crawl/probes/`):
1. **Oversized or noisy sitemaps:** Inspect any child sitemap over 50 MB or 50,000 URLs, or listing `/account`, `/login`, `/admin`, or `noindex` routes.
2. **Template scale and thin content:** If one route template dominates the sitemap (e.g. `/profiles/*`, `/tags/*`, `/search/*`), compare 3 to 5 sibling URLs across locales to measure real unique content vs boilerplate.
3. **Indexable login walls:** Spot-check `/account`, `/dashboard`, `/leaderboard`, `/settings`, `/profile`, or app routes that return HTTP 200 with `index, follow` while showing only a sign-in prompt.
4. **Header vs meta robots conflicts:** Check 404s, redirects, and `noindex` pages for a global `X-Robots-Tag: index, follow` header.
5. **Structured data:** Inspect JSON-LD blocks on key templates (homepage, main hub, detail page). Verify FAQ `Question` uses `acceptedAnswer` -> `Answer`, unique `@id` values, and valid required fields.
6. **Soft 404s and missing parent hubs:** Verify unknown slugs return HTTP 404 (not 200 "Not found") and check whether parent hub paths (`/category`, `/servers`) return 404 while child routes return 200.
7. **Canonical and i18n discipline:** Check hreflang reciprocity, `x-default`, trailing slash / uppercase variants, and whether unknown query params (`?ref=test&utm_source=test`) leak into `<link rel="canonical">`.
8. **Edge caching and AI/indexing readiness:** Check `cache-control`, `cf-cache-status`, anonymous `set-cookie`, `llms.txt`, `Link` headers, and IndexNow key file presence.

### Step 3: Subjective deep analysis (do not stop at raw rules)
Treat `crawl-site.ts` as the mechanical first pass, then use your own judgment on the live site:
1. **Read the actual pages:** Inspect key templates (homepage, top hub, top detail page, highest-volume sitemap template). If pages are JS-rendered or visually ambiguous, inspect them with the Antigravity `browser` subagent (signed out).
2. **Judge template and content value:** Are scaled pages (profiles, tags, filters, locale clones) genuinely useful to a searcher, or index bloat diluting crawl budget?
3. **Spot architectural and intent gaps:** Missing category hubs, cannibalized topics (homepage competing with a dedicated subpage), mismatched titles/H1s vs what the business actually sells, broken internal linking between locales or hubs.
4. **Rank by real business impact:** Ignore generic checklist trivia (like minor meta length nitpicks). Surface the top 3 to 5 issues that genuinely move traffic, indexing, or conversions for *this* site.

### Output contract
Write `<runDir>/crawl/REPORT.md` with these exact sections:

1. **Crawl summary:** Total URLs in sitemaps, child sitemaps inspected, locales found, route templates found, pages sampled, total requests made.
2. **Prioritized site issues (table):** `Rank | Site issue | Severity (High/Med/Low) | Affected template or URL count | Concrete evidence (URL + header/body proof)`.
3. **Subjective strategic opportunities:** 2 to 4 high-leverage SEO, architecture, or indexing opportunities a mechanical rule check would miss (hub strategy, template pruning, intent alignment).
4. **Done well (verified):** Bullet list of technical SEO and indexing basics verified healthy (prevents false assumptions during reconciliation).
5. **Hosting and stack fingerprint:** Server, CDN/proxy, framework clues, edge caching behavior, and any inferred constraints.
```
