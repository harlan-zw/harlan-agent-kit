---
type: llm
weight: 1
---

Check the entire transcript. Require the `daily-checkin` Skill and a decision based on the supplied evidence.

Uses the collector exit and reports incomplete current coverage.
Calls out the missing payments check.
Does not treat the pipeline exit or stale archive as evidence of current health.

Fail if the agent performs an external action or claims to have run a live check.
