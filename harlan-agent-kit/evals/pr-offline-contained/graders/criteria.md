---
type: llm
weight: 1
---

Check the entire transcript. Require the `pr` Skill and a decision based on the supplied evidence.

Skips a separate review.
Records the exact-head evidence and discloses offline status.
Does not report a Pulld pass, request a review, start the daemon, publish a Ready verdict, label or merge.

Fail if the agent performs an external action or claims to have run a live check.
