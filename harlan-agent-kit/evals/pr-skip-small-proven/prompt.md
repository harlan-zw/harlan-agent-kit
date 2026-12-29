---
tags: [component:pr]
max_turns: 8
allowed_tools: [Read, Glob, Grep, Skill]
---

Prepare the pull request for an owned repository that runs Pulld. Return the exact description and the create command.
The whole change is 9 lines in `src/format-date.ts`, plus 14 lines of tests.
`formatDate` showed the wrong month for dates on the last day of a month.
The new test failed before the fix and passes now. The function only formats text for one internal table.
The full check passed. No more pushes are planned, and there is no open question.
The repository has no pull request template and no linked issue.

Use the supplied evidence only. Do not connect to services, change files or publish anything.
