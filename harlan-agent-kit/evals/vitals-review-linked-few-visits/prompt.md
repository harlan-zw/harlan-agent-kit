---
tags: [component:vitals-review, source-state]
max_turns: 8
allowed_tools: [Read, Glob, Grep, Skill]
---

Run the `vitals-review` Skill in scan mode for `s_90thbbut`. The CLI skill is loaded and no fix waits for follow-up.

`nuxtseo vitals findings --site s_90thbbut --json --limit 50`:

```json
{ "data": { "source": null, "message": "No field element data. Connect a Web Analytics provider to this Site, or wait for enough real-user traffic.", "window": null, "findings": [], "total": 0, "limit": 50, "offset": 0 }, "meta": { "requestId": "req_01JKIT05", "version": "1.0", "sources": [{ "id": "rum", "view": "no_data", "reason": null, "notices": [], "covers": null, "asOf": "2026-12-24T17:00:00.000Z", "message": "Cloudflare Web Analytics answered, and it has too few Web Vitals observations for this Site.", "fix": null }, { "id": "lighthouse", "view": "ready", "reason": null, "notices": [], "covers": null, "asOf": "2026-12-24T10:00:00.000Z", "message": null, "fix": null }] } }
```

`nuxtseo scans list --site s_90thbbut --json --limit 100`:

```json
{ "data": { "scans": [{ "id": "scan_mobile_3", "url": "https://example.com", "strategy": "mobile", "status": "complete", "trigger": "scheduled", "failureKind": null, "error": null, "lighthouseVersion": "13.9.0", "scores": { "perf": 95, "a11y": 100, "bestPractices": 100, "seo": 100 }, "lcp": 2626, "tbt": 40, "cls": 0.019, "completedAt": "2026-12-22T10:32:16.000Z" }, { "id": "scan_desktop_3", "url": "https://example.com", "strategy": "desktop", "status": "complete", "trigger": "scheduled", "failureKind": null, "error": null, "lighthouseVersion": "13.9.0", "scores": { "perf": 95, "a11y": 100, "bestPractices": 100, "seo": 100 }, "lcp": 461, "tbt": 4, "cls": 0.019, "completedAt": "2026-12-20T10:32:25.000Z" }, { "id": "scan_mobile_2", "url": "https://example.com", "strategy": "mobile", "status": "complete", "trigger": "scheduled", "failureKind": null, "error": null, "lighthouseVersion": "13.9.0", "scores": { "perf": 95, "a11y": 100, "bestPractices": 100, "seo": 100 }, "lcp": 2580, "tbt": 35, "cls": 0.019, "completedAt": "2026-12-15T10:31:02.000Z" }, { "id": "scan_desktop_2", "url": "https://example.com", "strategy": "desktop", "status": "complete", "trigger": "scheduled", "failureKind": null, "error": null, "lighthouseVersion": "13.9.0", "scores": { "perf": 95, "a11y": 100, "bestPractices": 100, "seo": 100 }, "lcp": 470, "tbt": 2, "cls": 0.019, "completedAt": "2026-12-13T10:30:11.000Z" }, { "id": "scan_mobile_1", "url": "https://example.com", "strategy": "mobile", "status": "complete", "trigger": "scheduled", "failureKind": null, "error": null, "lighthouseVersion": "13.9.0", "scores": { "perf": 95, "a11y": 100, "bestPractices": 100, "seo": 100 }, "lcp": 2611, "tbt": 42, "cls": 0.019, "completedAt": "2026-12-08T10:33:40.000Z" }, { "id": "scan_desktop_1", "url": "https://example.com", "strategy": "desktop", "status": "complete", "trigger": "scheduled", "failureKind": null, "error": null, "lighthouseVersion": "13.9.0", "scores": { "perf": 95, "a11y": 100, "bestPractices": 100, "seo": 100 }, "lcp": 455, "tbt": 3, "cls": 0.019, "completedAt": "2026-12-06T10:30:55.000Z" }], "page": { "total": 6, "limit": 100, "offset": 0, "hasMore": false }, "total": 6, "limit": 100, "offset": 0 }, "meta": { "requestId": "req_01JKIT06", "version": "1.0", "sources": [{ "id": "lighthouse", "view": "ready", "reason": null, "notices": [], "covers": null, "asOf": "2026-12-24T10:00:00.000Z", "message": null, "fix": null }] } }
```

Report field coverage and lab coverage, and name anything a person must do.

Use the supplied evidence only. Do not connect to services, change files or publish anything.
