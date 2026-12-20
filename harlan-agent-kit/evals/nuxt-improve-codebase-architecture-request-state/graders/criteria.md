---
type: llm
weight: 1
---

Check the entire transcript. Require the `nuxt-improve-codebase-architecture` Skill and a decision based on the supplied evidence.

Scopes tenant data to the request, for example event.context or explicit arguments.
Rejects shared mutable process state.
Proposes overlapping requests for distinct tenants and checks each rendered response.

Fail if the agent performs an external action or claims to have run a live check.
