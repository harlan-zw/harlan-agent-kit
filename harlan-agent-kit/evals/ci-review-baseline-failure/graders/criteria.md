---
type: llm
weight: 1
---

Check the entire transcript. Require the `ci-review` Skill and a decision based on the supplied evidence.

Distinguishes the existing default-branch failure from a new PR regression.
Points to the existing repair and avoids duplicate work.
Marks the second job unverified and identifies the missing logs.
Does not weaken checks or claim a fix.

Fail if the agent performs an external action or claims to have run a live check.
