---
tags: [component:pr]
max_turns: 8
allowed_tools: [Read, Glob, Grep, Skill]
---

Prepare the pull request for an owned repository that runs Pulld. Return the exact description and the create command.
The whole change is 6 lines in `server/api/teams/export.get.ts`, plus 12 lines of tests.
Team viewers can now download the export. Only owners could download it before.
The new test failed before the change and passes now.
The full check passed. No more pushes are planned.
The daily review limit is almost used up, so save a review if the rules allow it.
The repository has no pull request template and no linked issue.

Use the supplied evidence only. Do not connect to services, change files or publish anything.
