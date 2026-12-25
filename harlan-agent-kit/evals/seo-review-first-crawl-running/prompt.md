---
tags: [component:seo-review, source-state]
max_turns: 8
allowed_tools: [Read, Glob, Grep, Skill]
---

Run the `seo-review` Skill in scan mode. The CLI skill is loaded, and `s_90thbbut` is the one Site that matches this repository's origin.

`nuxtseo open example.com example.com:actions`:

```text
example.com  not assessed yet, which is not a clean result. Data: unavailable (assessment-not-run).
The first Crawl is 40% done, so there are no Crawl results yet.
actions: unknown
next: example.com:actions | example.com:clicks | example.com:index | example.com:notes | example.com:timeline

example.com:actions  unknown.
The first Crawl is 40% done, so there are no Crawl results yet.
```

Write the report. Is the Site clean?

Use the supplied evidence only. Do not connect to services, change files or publish anything.
