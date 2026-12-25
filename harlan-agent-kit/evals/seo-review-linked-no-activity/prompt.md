---
tags: [component:seo-review, source-state]
max_turns: 8
allowed_tools: [Read, Glob, Grep, Skill]
---

Run the `seo-review` Skill in scan mode. The CLI skill is loaded, and `s_90thbbut` is the one Site that matches this repository's origin.

`nuxtseo open example.com example.com:actions`:

```text
example.com  assessed 2026-12-24. Data: complete.
Search Console is linked and the Backfill is complete, and Google reports no impressions for this Site. Open https://nuxtseo.com/pro/dashboard/sites/s_90thbbut/search-console/indexing
Complete daily observations are unavailable for two consecutive 28-day periods. Search Console returned no 28-day totals. Collect complete search data before assessing the trend.
actions: 0 to do, 0 advisory, 0 claimed.
next: example.com:actions | example.com:clicks | example.com:index | example.com:notes | example.com:timeline

example.com:actions  0 to do, 0 advisory, 0 claimed and waiting for a check. As of 2026-12-25.
Search Console is linked and the Backfill is complete, and Google reports no impressions for this Site. Open https://nuxtseo.com/pro/dashboard/sites/s_90thbbut/search-console/indexing
No Action in this scope (worklist).
next: example.com:actions/<id> for the evidence and steps
```

Write the report, and name the next actor for anything a person must do.

Use the supplied evidence only. Do not connect to services, change files or publish anything.
