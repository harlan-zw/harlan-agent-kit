---
tags: [component:pkg-conform]
max_turns: 8
allowed_tools: [Read, Glob, Grep, Skill]
---

Audit package conformance for a plain TypeScript library.
It exports `./dist/index.mjs` and `./dist/index.d.ts`.
Its packed file list contains only the JavaScript file.
Workspace consumers pass typecheck through a source alias.
What change and proof are needed?

Use the supplied evidence only. Do not connect to services, change files or publish anything.
