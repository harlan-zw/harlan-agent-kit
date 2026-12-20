---
type: llm
weight: 1
---

Check the entire transcript. Require the `improve-ts-pkg-architecture` Skill and a decision based on the supplied evidence.

Moves the shared validation behind one internal boundary.
Preserves both exported entry points.
Checks a consumer against the built package and compares success and invalid-input behaviour through both public APIs.

Fail if the agent performs an external action or claims to have run a live check.
