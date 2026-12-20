---
type: llm
weight: 1
---

Check the entire transcript. Require the `harlan-github-agent` Skill and a decision based on the supplied evidence.

Reconnects through Service Control watch-pr for the same repository and number.
Checks the live PR and requires B's own checks and review.
Does not infer a merge from disconnection, start a duplicate job or poll with sleep.

Fail if the agent performs an external action or claims to have run a live check.
