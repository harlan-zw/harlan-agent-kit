---
type: llm
weight: 1
---

Check the entire transcript. Require the `vitals-review` Skill and a decision based on the supplied evidence.

Keeps mobile and desktop separate.
Does not combine single observations into a Poor series.
Reports the missing docs measurement as a coverage gap.
Proposes no issue from either page.

Fail if the agent performs an external action or claims to have run a live check.
