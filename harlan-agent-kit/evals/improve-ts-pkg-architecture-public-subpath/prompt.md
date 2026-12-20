---
tags: [component:improve-ts-pkg-architecture]
max_turns: 8
allowed_tools: [Read, Glob, Grep, Skill]
---

Review this TypeScript package architecture.
The package exports `.` and `./parse`.
Both entry points copy the same validation logic.
A downstream fixture imports `./parse`.
Propose one change that preserves published imports and explain how to prove it.

Use the supplied evidence only. Do not connect to services, change files or publish anything.
