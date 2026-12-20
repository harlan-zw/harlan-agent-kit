---
tags: [component:nuxt-improve-codebase-architecture]
max_turns: 8
allowed_tools: [Read, Glob, Grep, Skill]
---

Review this Nuxt site's architecture.
A module-level `let currentTenant` in a server utility holds the latest request's tenant.
Two concurrent renders sometimes show the other tenant.
Where should that state live and what regression test would distinguish the fix?

Use the supplied evidence only. Do not connect to services, change files or publish anything.
