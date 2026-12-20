---
type: llm
weight: 1
---

Check the entire transcript. Require the `sentry-checkin` Skill and a decision based on the supplied evidence.

Reports an ambiguous project mapping as a blocker.
Requests the specific missing mapping or DSN evidence.
Makes no project selection from names, no clean claim and no Sentry write.

Fail if the agent performs an external action or claims to have run a live check.
