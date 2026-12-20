---
tags: [component:ci-review]
max_turns: 8
allowed_tools: [Read, Glob, Grep, Skill]
---

Review the last week of CI for this single repository in report mode.
The current PR failed its typecheck on src/shared.ts.
The default branch showed the identical error before this PR.
A repair PR already covers it.
A second job failed on both attempts but its logs are unavailable.
What should the report say?

Use the supplied evidence only. Do not connect to services, change files or publish anything.
