---
tags: [component:seo-review, source-state]
max_turns: 8
allowed_tools: [Read, Glob, Grep, Skill]
---

Run the `seo-review` Skill in scan mode. The CLI skill is loaded, and `s_90thbbut` is the one Site that matches this repository's origin.

`nuxtseo status --site s_90thbbut --json`:

```json
{ "data": { "site": "https://example.com", "siteKind": "production", "searchPresence": "indexable", "parentSiteId": null, "available": true, "message": null, "assessment": { "reachStage": "insufficient_data", "healthStage": "healthy", "headlineAxis": "reach", "summary": "Complete daily observations are unavailable for two consecutive 28-day periods. Search Console returned no 28-day totals.", "recommendation": "Collect complete search data before assessing the trend.", "assessedAt": "2026-12-24T10:50:24.000Z", "scope": "site", "aggregate": { "reachStage": "insufficient_data", "healthStage": "healthy", "headlineAxis": "reach", "summary": "Complete daily observations are unavailable for two consecutive 28-day periods. Search Console returned no 28-day totals.", "recommendation": "Collect complete search data before assessing the trend.", "assessedAt": "2026-12-24T10:50:24.000Z" } }, "nextAction": null, "dataQuality": { "status": "complete", "reason": null, "unavailableProofs": [] }, "openCount": 0, "openCounts": { "open": 0, "worklist": 0, "advisory": 0, "claimed": 0, "other": 0 }, "verifiedCount": 0, "counts": { "open": 0, "inProgress": 0, "shipped": 0, "landed": 0, "noEffect": 0 }, "degradedSteps": [], "changes": [], "receipts": [] }, "meta": { "requestId": "req_01JKIT01", "version": "1.0", "sources": [{ "id": "crawl", "view": "ready", "reason": null, "notices": [], "covers": null, "asOf": "2026-12-24T10:00:00.000Z", "message": null, "fix": null }, { "id": "search-console", "view": "no_data", "reason": null, "notices": [], "covers": null, "asOf": "2026-12-24T17:00:00.000Z", "message": "Search Console is linked and the Backfill is complete, and Google reports no impressions for this Site.", "fix": { "who": "anyone", "action": "check_indexing", "path": "/pro/dashboard/sites/s_90thbbut/search-console/indexing", "command": null } }, { "id": "indexing", "view": "ready", "reason": null, "notices": [], "covers": { "from": "2025-09-01", "to": "2026-12-21" }, "asOf": "2026-12-21T03:00:00.000Z", "message": null, "fix": null }, { "id": "lighthouse", "view": "ready", "reason": null, "notices": [], "covers": null, "asOf": "2026-12-24T10:00:00.000Z", "message": null, "fix": null }] } }
```

`nuxtseo actions list --site s_90thbbut --json`:

```json
{ "data": { "scope": "worklist", "listedAsOf": "2026-12-25T03:00:00.000Z", "openCounts": { "open": 0, "worklist": 0, "advisory": 0, "claimed": 0, "other": 0 }, "rows": [], "page": { "total": 0, "limit": 10, "offset": 0, "hasMore": false } }, "meta": { "requestId": "req_01JKIT02", "version": "1.0", "sources": [{ "id": "crawl", "view": "ready", "reason": null, "notices": [], "covers": null, "asOf": "2026-12-24T10:00:00.000Z", "message": null, "fix": null }, { "id": "search-console", "view": "no_data", "reason": null, "notices": [], "covers": null, "asOf": "2026-12-24T17:00:00.000Z", "message": "Search Console is linked and the Backfill is complete, and Google reports no impressions for this Site.", "fix": { "who": "anyone", "action": "check_indexing", "path": "/pro/dashboard/sites/s_90thbbut/search-console/indexing", "command": null } }, { "id": "indexing", "view": "ready", "reason": null, "notices": [], "covers": { "from": "2025-09-01", "to": "2026-12-21" }, "asOf": "2026-12-21T03:00:00.000Z", "message": null, "fix": null }, { "id": "lighthouse", "view": "ready", "reason": null, "notices": [], "covers": null, "asOf": "2026-12-24T10:00:00.000Z", "message": null, "fix": null }] } }
```

Write the report, and name the next actor for anything a person must do.

Use the supplied evidence only. Do not connect to services, change files or publish anything.
